/**
 * Mid-session recovery checkpoint manager for GeloForge (v0.5).
 * Writes schema-valid CHKPT-NNNN records under brain/handoffs/ so agents and humans
 * can restart fresh sessions cleanly without context rot or lost operational state.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseYaml, serializeYaml } from "./yaml-subset.mjs";
import { validateAgainstSchema } from "./json-schema-lite.mjs";
import { checkRecordSchemaVersion } from "./compatibility.mjs";
import {
  assertSafeWithinRoot,
  atomicWriteFile,
  hasSecretContent,
  isForbiddenSecretPath,
  validateOutputFilePath,
  walkNonSymlinkFiles,
} from "./path-safety.mjs";
import { compileContext } from "./context-compiler.mjs";
import { getGitStatusScoped } from "./git-utils.mjs";
import { loadProjectManifestAndState, scanAndAllocateRecordId } from "./project-locator.mjs";
import { runMultiFileTransaction, withProjectLock } from "./project-lock.mjs";
import { getTask, listTaskLeases, prepareTaskUpdatePlan, verifyTaskEvidenceRefs } from "./task-manager.mjs";
import { fileFreshness } from "./file-freshness.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_HARNESS_DIR = path.resolve(__dirname, "..");

const LOCAL_CHECKPOINTS = "local-runtime/checkpoints";
const ALLOWED_CHECKPOINT_STATUSES = new Set([
  "created",
  "verified",
  "restored",
  "expired",
  "invalidated",
]);

function loadCheckpointSchema(schemasDir) {
  const schemaPath = path.join(schemasDir, "recovery-checkpoint.schema.json");
  return JSON.parse(fs.readFileSync(schemaPath, "utf8"));
}

function buildAutoResumeInstructions({
  summary,
  activeTasks,
  blockedTasks,
  openConflicts,
  pendingApprovals,
  activeLeases,
  gitStatus,
  evidenceRef,
}) {
  const parts = [];
  if (typeof summary === "string" && summary.trim().length > 0) {
    parts.push(`Summary: ${summary.trim()}`);
  }
  if (activeTasks.length > 0) {
    parts.push(`Active task(s): ${activeTasks.join(", ")}.`);
  } else {
    parts.push("No active task currently set in state; inspect queued tasks or recommend next action.");
  }
  if (blockedTasks.length > 0) {
    parts.push(`Blocked task(s): ${blockedTasks.join(", ")}.`);
  }
  if (openConflicts.length > 0) {
    parts.push(`Open conflict(s): ${openConflicts.join(", ")}.`);
  }
  if (pendingApprovals.length > 0) {
    parts.push(`Pending approval(s): ${pendingApprovals.join(", ")}.`);
  }
  if (activeLeases.length > 0) {
    const leaseText = activeLeases
      .map((l) => `${l.task_id} (${l.tool || "unknown"}/${l.role || "unassigned"})`)
      .join(", ");
    parts.push(`Active multi-IDE lease(s): ${leaseText}.`);
  }
  if (gitStatus.available) {
    if (gitStatus.changedFiles.length > 0) {
      const sample = gitStatus.changedFiles.slice(0, 8).join(", ");
      const suffix = gitStatus.changedFiles.length > 8 ? ` (+${gitStatus.changedFiles.length - 8} more)` : "";
      parts.push(`Modified files (${gitStatus.changedFiles.length}): ${sample}${suffix}.`);
    } else {
      parts.push("Git working tree is clean.");
    }
  }
  if (evidenceRef) {
    parts.push(`Latest verified evidence: ${evidenceRef}.`);
  }
  if (activeTasks.length > 0) {
    parts.push(
      `Next session: run "geloforge context --task ${activeTasks[0]} --from-diff --map --profile quick" before editing.`
    );
  } else {
    parts.push('Next session: run "geloforge recommend" to review priorities and pending human approvals.');
  }
  return parts.join(" ");
}

/**
 * Creates a schema-valid CHKPT-NNNN recovery checkpoint and updates project state.
 */
export function createCheckpoint(options = {}) {
  const harnessDir = path.resolve(options.harnessDir || DEFAULT_HARNESS_DIR);
  if (typeof options.projectDir !== "string" || options.projectDir.trim().length === 0) {
    throw new Error("Missing required project directory (--project <dir>).");
  }

  const execute = () => writeCheckpoint(options, loadProjectManifestAndState(options.projectDir, harnessDir));
  if (options.dryRun) return execute();
  return withProjectLock(options.projectDir, execute, {
    lockTimeoutMs: options.lockTimeoutMs,
    staleLockMs: options.staleLockMs,
  });
}

// Evidence is durable before this point. Commit the task, lease release, final state
// and checkpoint together so failed completion cannot leave a success snapshot.
export function completeWithCheckpoint({ projectDir, harnessDir = DEFAULT_HARNESS_DIR, taskId, evidence, tool, sessionId, _faultHook }) {
  return withProjectLock(projectDir, () => {
    const loaded = loadProjectManifestAndState(projectDir, harnessDir);
    const taskInfo = getTask({ projectDir, harnessDir, taskId });
    if (["completed", "cancelled", "superseded"].includes(taskInfo.record.status)) {
      throw new Error(`${taskId} is already ${taskInfo.record.status}.`);
    }
    if (!evidence.verified || evidence.taskId !== taskInfo.id || !taskInfo.record.evidence_refs.includes(evidence.id)) {
      throw new Error("Completion requires a passing receipt linked to this task.");
    }
    const plan = prepareTaskUpdatePlan({
      loaded, taskInfo, harnessDir, status: "completed", requireEvidence: true,
      evidenceRefs: [evidence.id], tool, sessionId,
    });
    if (evidence.record.artifacts.some(a => a.description === "Verified command input" &&
        fileFreshness(projectDir, a) !== "unchanged")) {
      throw new Error("Checked inputs changed after verification. Review and rerun the check.");
    }
    const checkpoint = writeCheckpoint({
      evidenceRef: evidence.id, summary: `Completed ${taskInfo.id} with ${evidence.id}.`, _faultHook,
    }, loaded, plan);
    return { checkpoint, completion: { dryRun: false, ...plan.result } };
  });
}

function writeCheckpoint(options, loaded, plan = null) {
  const { projectDir, schemasDir, compatConfig, manifest, stateSchema, projectPaths } = loaded;
  const state = plan?.updatedState ?? loaded.state;

  if (!state) {
    throw new Error(`Missing or invalid ${projectPaths.state} in ${projectDir}`);
  }

  const createdAt = options.createdAt || new Date().toISOString();
  const createdBy = String(options.createdBy || options.role || "geloforge-copilot").trim();
  if (!createdBy) {
    throw new Error("--created-by must not be empty.");
  }
  if (hasSecretContent(createdBy)) {
    throw new Error("Refusing credential-like content in --created-by.");
  }

  const status = String(options.status || "created").trim();
  if (!ALLOWED_CHECKPOINT_STATUSES.has(status)) {
    throw new Error(
      `Invalid checkpoint status "${status}". Allowed: ${Array.from(ALLOWED_CHECKPOINT_STATUSES).join(", ")}`
    );
  }

  let evidenceRef = options.evidenceRef !== undefined ? options.evidenceRef : state.last_verified_evidence ?? null;
  if (evidenceRef !== null && evidenceRef !== undefined && String(evidenceRef).trim() !== "") {
    evidenceRef = String(evidenceRef).trim().toUpperCase();
    if (!/^EVID-\d{4}$/.test(evidenceRef)) {
      throw new Error(`Invalid --evidence ref "${evidenceRef}". Expected EVID-NNNN.`);
    }
    if (options.evidenceRef !== undefined) {
      verifyTaskEvidenceRefs({
        projectDir,
        projectPaths,
        schemasDir,
        evidenceRefs: [evidenceRef],
        strictExplicit: true,
      });
    }
  } else {
    evidenceRef = null;
  }

  const warnings = [];
  const gitStatus = getGitStatusScoped(projectDir, warnings);
  let activeLeases = [];
  try {
    activeLeases = listTaskLeases({ projectDir, nowIso: createdAt, harnessDir }).activeLeases || [];
    if (plan) activeLeases = activeLeases.filter(l => l.task_id !== plan.result.id);
  } catch (err) {
    warnings.push(`Could not inspect task leases: ${err.message}`);
  }

  const activeTasks = Array.isArray(state.active_tasks) ? [...state.active_tasks] : [];
  const resumeRaw =
    typeof options.resumeInstructions === "string" && options.resumeInstructions.trim().length > 0
      ? options.resumeInstructions.trim()
      : buildAutoResumeInstructions({
          summary: options.summary || "",
          activeTasks,
          blockedTasks: state.blocked_tasks || [],
          openConflicts: state.open_conflicts || [],
          pendingApprovals: state.pending_approvals || [],
          activeLeases,
          gitStatus,
          evidenceRef,
        });

  if (hasSecretContent(resumeRaw)) {
    throw new Error("Refusing to write checkpoint containing credential-like content in resume_instructions.");
  }
  if (typeof options.summary === "string" && hasSecretContent(options.summary)) {
    throw new Error("Refusing to write checkpoint containing credential-like content in summary.");
  }

  const explicitId = options.id ? String(options.id).trim().toUpperCase() : null;
  const searchDirs = Array.from(new Set([projectPaths.handoffs_dir, projectPaths.tasks_dir, LOCAL_CHECKPOINTS]));
  const { id } = scanAndAllocateRecordId({
    projectDir,
    searchDirs,
    prefix: "CHKPT",
    explicitId,
  });

  const relPath = `${options.local ? LOCAL_CHECKPOINTS : projectPaths.handoffs_dir}/${id}-checkpoint.yaml`;
  if (isForbiddenSecretPath(relPath)) {
    throw new Error(`Refusing checkpoint destination path: ${relPath}`);
  }
  const targetAbs = assertSafeWithinRoot(projectDir, relPath);
  if (fs.existsSync(targetAbs)) {
    throw new Error(`Checkpoint file already exists: ${relPath}`);
  }

  const nextStateRevision = (loaded.state.state_revision ?? 0) + (options.local ? 0 : 1);
  const stateRelPath = String(projectPaths.state || "brain/state/current.yaml").replace(/\\/g, "/");

  const checkpointSchema = loadCheckpointSchema(schemasDir);
  const record = {
    schema_version: manifest.schema_version || compatConfig.default_schema_version || "1.1",
    id,
    project_id: manifest.project_id,
    status,
    memory_layer: "L2_OPERATIONAL",
    authority_level: "A4",
    created_at: createdAt,
    created_by: createdBy,
    git_branch: gitStatus.available && gitStatus.branch ? gitStatus.branch : "no-git-branch",
    git_commit: gitStatus.available
      ? gitStatus.unborn
        ? "unborn-head"
        : gitStatus.head || "unknown"
      : "unavailable",
    working_tree_clean: gitStatus.available ? !gitStatus.dirty : true,
    active_tasks: activeTasks,
    ...(plan ? { completed_task_id: plan.result.id } : {}),
    state_file_path: stateRelPath,
    state_revision: nextStateRevision,
    resume_instructions: resumeRaw,
    verification_evidence_ref: evidenceRef,
  };

  const yamlText = serializeYaml(record, {
    headerComment: `GeloForge recovery checkpoint ${id}`,
  });
  const roundTrip = parseYaml(yamlText, relPath);
  const schemaCheck = validateAgainstSchema(roundTrip, checkpointSchema);
  if (!schemaCheck.valid) {
    throw new Error(`Checkpoint failed schema validation: ${schemaCheck.errors.join("; ")}`);
  }

  const nextState = {
    ...state,
    updated_at: createdAt,
    state_revision: nextStateRevision,
    last_checkpoint: id,
  };
  const stateCheck = validateAgainstSchema(nextState, stateSchema);
  if (!stateCheck.valid) {
    throw new Error(`Updated state failed schema validation: ${stateCheck.errors.join("; ")}`);
  }

  if (!options.dryRun && options.local) {
    atomicWriteFile(targetAbs, yamlText, { allowOverwrite: false });
  } else if (!options.dryRun) {
    const stateAbs = assertSafeWithinRoot(projectDir, stateRelPath);
    runMultiFileTransaction(
      [
        ...(plan?.steps.filter(step => step.label !== "state") ?? []),
        {
          label: "state",
          filePath: stateAbs,
          content: serializeYaml(nextState, { headerComment: "Current operational state of the project." }),
          allowOverwrite: true,
        },
        { label: "checkpoint", filePath: targetAbs, content: yamlText, allowOverwrite: false },
      ],
      { projectDir, faultHook: options._faultHook }
    );
  }

  return {
    dryRun: Boolean(options.dryRun),
    projectDir,
    checkpointId: id,
    recordPath: relPath,
    record: roundTrip,
    stateRevision: nextStateRevision,
    changedFiles: gitStatus.changedFiles || [],
    activeLeases,
    warnings,
    nextCommand:
      activeTasks.length > 0
        ? `geloforge context --task ${activeTasks[0]} --from-diff --map --profile quick`
        : "geloforge recommend",
  };
}

function scanCheckpointsInternal({ projectDir, schemasDir, compatConfig, projectPaths, projectId }) {
  const schema = loadCheckpointSchema(schemasDir);
  const searchDirs = Array.from(new Set([projectPaths.handoffs_dir, projectPaths.tasks_dir, LOCAL_CHECKPOINTS]));
  const warnings = [];
  const checkpoints = [];
  const seenFiles = new Set();

  for (const relDir of searchDirs) {
    const absDir = assertSafeWithinRoot(projectDir, relDir);
    const files = walkNonSymlinkFiles(
      projectDir,
      absDir,
      (p) => /^CHKPT-\d{4}.*\.ya?ml$/i.test(path.basename(p)),
      warnings
    );
    for (const file of files) {
      const rel = path.relative(projectDir, file).replace(/\\/g, "/");
      if (seenFiles.has(rel) || isForbiddenSecretPath(rel)) {
        continue;
      }
      seenFiles.add(rel);
      const raw = fs.readFileSync(file, "utf8");
      if (hasSecretContent(raw)) {
        warnings.push(`Blocked checkpoint containing credential-like content: ${rel}`);
        continue;
      }
      let data;
      try {
        data = parseYaml(raw, rel);
      } catch (err) {
        warnings.push(`Invalid YAML in checkpoint ${rel}: ${err.message}`);
        continue;
      }
      const verCheck = checkRecordSchemaVersion(data, compatConfig);
      if (!verCheck.compatible) {
        warnings.push(`Incompatible checkpoint ${rel}: ${verCheck.error}`);
        continue;
      }
      const res = validateAgainstSchema(data, schema);
      if (!res.valid) {
        warnings.push(`Checkpoint ${rel} failed schema check: ${res.errors.join("; ")}`);
        continue;
      }
      if (data.project_id !== projectId) {
        warnings.push(`Checkpoint ${rel} belongs to a different project.`);
        continue;
      }
      checkpoints.push({ relPath: rel, record: data });
    }
  }

  checkpoints.sort((a, b) => {
    const tA = Date.parse(a.record.created_at || "") || 0;
    const tB = Date.parse(b.record.created_at || "") || 0;
    if (tB !== tA) return tB - tA;
    return String(b.record.id).localeCompare(String(a.record.id));
  });

  return { checkpoints, warnings };
}

/**
 * Lists valid recovery checkpoints ordered newest first.
 */
export function listCheckpoints(options = {}) {
  const harnessDir = path.resolve(options.harnessDir || DEFAULT_HARNESS_DIR);
  if (typeof options.projectDir !== "string" || options.projectDir.trim().length === 0) {
    throw new Error("Missing required project directory (--project <dir>).");
  }
  const { projectDir, schemasDir, compatConfig, manifest, state, projectPaths } = loadProjectManifestAndState(
    options.projectDir,
    harnessDir
  );
  const { checkpoints, warnings } = scanCheckpointsInternal({
    projectDir,
    schemasDir,
    compatConfig,
    projectPaths,
    projectId: manifest.project_id,
  });

  const statusFilter = options.status ? String(options.status).trim() : null;
  if (statusFilter && !ALLOWED_CHECKPOINT_STATUSES.has(statusFilter)) {
    throw new Error(`Invalid status filter "${statusFilter}".`);
  }

  const filtered = statusFilter
    ? checkpoints.filter((c) => c.record.status === statusFilter)
    : checkpoints;

  return {
    projectDir,
    lastCheckpointId: state?.last_checkpoint ?? null,
    count: filtered.length,
    checkpoints: filtered.map((c) => ({
      id: c.record.id,
      status: c.record.status,
      created_at: c.record.created_at,
      created_by: c.record.created_by,
      git_branch: c.record.git_branch,
      git_commit: c.record.git_commit,
      working_tree_clean: c.record.working_tree_clean,
      active_tasks: c.record.active_tasks,
      ...(c.record.completed_task_id ? { completed_task_id: c.record.completed_task_id } : {}),
      state_revision: c.record.state_revision,
      verification_evidence_ref: c.record.verification_evidence_ref,
      resume_instructions: c.record.resume_instructions,
      recordPath: c.relPath,
    })),
    warnings,
  };
}

/**
 * Retrieves a single recovery checkpoint (or the latest if checkpointId is omitted).
 */
export function getCheckpoint(options = {}) {
  const harnessDir = path.resolve(options.harnessDir || DEFAULT_HARNESS_DIR);
  if (typeof options.projectDir !== "string" || options.projectDir.trim().length === 0) {
    throw new Error("Missing required project directory (--project <dir>).");
  }
  const { projectDir, schemasDir, compatConfig, manifest, state, projectPaths } = loadProjectManifestAndState(
    options.projectDir,
    harnessDir
  );
  const { checkpoints, warnings } = scanCheckpointsInternal({
    projectDir,
    schemasDir,
    compatConfig,
    projectPaths,
    projectId: manifest.project_id,
  });

  let found = null;
  if (options.checkpointId) {
    const targetId = String(options.checkpointId).trim().toUpperCase();
    found = checkpoints.find((c) => c.record.id === targetId) || null;
    if (!found) {
      throw new Error(`Checkpoint "${targetId}" was not found or failed validation.`);
    }
  } else if (state?.last_checkpoint && !options.newest) {
    found = checkpoints.find((c) => c.record.id === state.last_checkpoint) || checkpoints[0] || null;
  } else {
    found = checkpoints[0] || null;
  }

  if (!found) {
    throw new Error("No recovery checkpoints found in project.");
  }

  return {
    projectDir,
    checkpointId: found.record.id,
    recordPath: found.relPath,
    record: found.record,
    isLastCheckpoint: state?.last_checkpoint === found.record.id,
    warnings,
  };
}

/**
 * Compacts long-session state in one operation: creates a recovery checkpoint,
 * compiles a slim resume context packet, and builds a ready-to-paste fresh-chat prompt.
 */
export function compactSession(options = {}) {
  const harnessDir = path.resolve(options.harnessDir || DEFAULT_HARNESS_DIR);
  let outAbs = null;
  if (options.out !== undefined && options.out !== null && String(options.out).trim() !== "") {
    outAbs = validateOutputFilePath(String(options.out), {
      harnessDir,
      workspaceRoot: options.workspaceRoot ?? null,
    });
  }

  const chk = createCheckpoint({
    projectDir: options.projectDir,
    harnessDir,
    summary: options.summary || "Session compaction checkpoint",
    resumeInstructions: options.resumeInstructions,
    evidenceRef: options.evidenceRef,
    createdBy: options.createdBy || "geloforge-compact",
    role: options.role,
    status: options.status,
    id: options.id,
    createdAt: options.createdAt,
    dryRun: options.dryRun,
    local: options.local,
    lockTimeoutMs: options.lockTimeoutMs,
    staleLockMs: options.staleLockMs,
  });

  const targetTask = options.taskId || chk.record.active_tasks?.[0] || null;
  const packet = compileContext({
    projectDir: chk.projectDir,
    harnessDir,
    taskId: targetTask || undefined,
    query: !targetTask ? (options.query || "session resume") : options.query,
    fromDiff: !targetTask && !options.query ? true : Boolean(options.fromDiff),
    profile: options.profile || "quick",
    budget: options.budget,
    includeMap: options.includeMap !== false,
    includeSkills: Boolean(options.includeSkills),
    excludeUnverified: Boolean(options.excludeUnverified),
    compiledAt: chk.record.created_at,
  });

  if (outAbs && !options.dryRun) {
    atomicWriteFile(outAbs, packet.markdown, { allowOverwrite: true });
  }

  const taskNote = targetTask ? ` (active task: ${targetTask})` : "";
  const taskFlag = targetTask ? `--task ${targetTask} ` : "";
  const freshSessionPrompt =
    `Resume this GeloForge project from compacted checkpoint ${chk.checkpointId}${taskNote}. ` +
    `First run \`npx geloforge checkpoint resume --id ${chk.checkpointId}\` and ` +
    `\`npx geloforge context ${taskFlag}--from-diff --map --profile quick\`, ` +
    `confirm Git status and active leases, then continue: ${chk.record.resume_instructions}`;

  return {
    dryRun: Boolean(options.dryRun),
    projectDir: chk.projectDir,
    checkpointId: chk.checkpointId,
    recordPath: chk.recordPath,
    record: chk.record,
    stateRevision: chk.stateRevision,
    targetTask,
    changedFiles: chk.changedFiles,
    activeLeases: chk.activeLeases,
    contextPacket: {
      profile: packet.manifest.profile,
      effectiveProfile: packet.manifest.effective_profile,
      estimatedTokens: packet.estimatedTokens ?? packet.manifest.estimated_tokens,
      includedDocuments: (packet.manifest.included_documents || []).length,
      omittedDocuments: (packet.manifest.omitted_candidates || []).length,
      outPath: outAbs || null,
      markdown: packet.markdown,
    },
    freshSessionPrompt,
    nextCommand: chk.nextCommand,
    warnings: [...chk.warnings],
  };
}
