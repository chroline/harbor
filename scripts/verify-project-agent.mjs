// Verify and redact the isolated debug app's live receipts. Never export session
// IDs, credentials, provider logs, or transcript text into the repository.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [
  ,
  ,
  connectionDirectory,
  projectDirectory,
  imageDirectory,
  lifecycleDirectory,
  peersDirectory,
] = process.argv;
if (!peersDirectory) {
  throw new Error(
    "Pass the connection, project, image, lifecycle and peers acceptance directories",
  );
}

function read(directory, phase) {
  const report = JSON.parse(
    readFileSync(join(directory, `acceptance-${phase}.json`), "utf8"),
  );
  assert.equal(report.phase, phase);
  assert.equal(report.passed, true, report.error);
  return report.evidence;
}

const connection = read(connectionDirectory, "connect");
const created = read(projectDirectory, "create");
const queued = read(projectDirectory, "queue");
const restarted = read(projectDirectory, "restart");
const peers = read(peersDirectory, "peers");
const image = read(imageDirectory, "image");
const lifecycle = read(lifecycleDirectory, "lifecycle");
const recovery = read(lifecycleDirectory, "recover");
assert.equal(connection.toolsDiscovered, true);
for (const phase of [created, image, lifecycle, recovery, peers]) {
  assert.equal(phase.provider, connection.provider);
  for (const key of ["adapterVersion", "nativeVersion", "instructionVersion"]) {
    assert.ok(connection.installation[key], key);
    assert.equal(phase.installation[key], connection.installation[key], key);
  }
}
for (const key of ["project", "lead", "worker"]) {
  assert.ok(lifecycle[key], key);
  assert.equal(recovery[key], lifecycle[key], key);
}
assert.notEqual(lifecycle.lead, lifecycle.worker);

function verifiedFlags(receipt, flags) {
  return Object.fromEntries(
    flags.map((key) => {
      assert.equal(receipt[key], true, key);
      return [key, receipt[key]];
    }),
  );
}

assert.equal(peers.siblingCopies, 1);
const isolated = verifiedFlags(peers, [
  "workerStatusAndPlan",
  "multipleChoice",
  "sharedFolderIsolation",
  "selfDeliveryDenied",
]);
const project = verifiedFlags(lifecycle, [
  "introductionOnce",
  "contextRefreshed",
  "leadAnswered",
  "workerInherited",
  "busyFreshRejected",
  "roleEnforced",
  "listedBothRoles",
  "workerStopped",
  "createAndSendIdempotent",
]);
const recovered = verifiedFlags(recovery, [
  "restoredWorker",
  "freshPreservedHistory",
  "staleFamilyDenied",
  "staleReplacementDenied",
  "workspaceMove",
  "sharedWorkspacePreserved",
]);
assert.ok(lifecycle.model.model);
assert.equal(lifecycle.held, 2);
assert.equal(recovery.interrupted, lifecycle.held);
assert.equal(recovery.cancelled, 1);
assert.equal(recovery.resumedCopies, 1);
assert.equal(recovery.deletedConversations, 3);

const forwarded = verifiedFlags(image, [
  "exactImageBytesPreserved",
  "childPreviewPersisted",
  "returnedImageBytesPreserved",
  "parentPreviewPersisted",
]);
assert.ok(image.model.model);
assert.ok(
  Number.isInteger(image.extraTextMessages) && image.extraTextMessages >= 0,
);
// This checks two recognizable details of the specific test icon, not general vision.
assert.match(image.childReply, /black|dark|charcoal/i);
assert.match(image.childReply, /cursor|arrow|pointer|sail/i);
assert.ok(created.root && created.child && created.root !== created.child);
assert.ok(
  created.nativeRoot &&
    created.nativeChild &&
    created.nativeRoot !== created.nativeChild,
);
for (const phase of [queued, restarted]) {
  assert.equal(phase.root, created.root);
  assert.equal(phase.child, created.child);
}
assert.equal(created.ordinaryChild, true);
assert.equal(created.nativeSubagents, 0);
assert.equal(created.questionAnswer, "HARBOR-ANSWER-42");
assert.ok(created.modelChanged);
function verifySteering(direction) {
  const delivery = queued[direction];
  assert.ok(delivery, direction);
  const flags = verifiedFlags(delivery, [
    "steeredBeforeQueuedHuman",
    "senderReturnedWithoutWaiting",
    "questionCancelledBySteer",
  ]);
  assert.equal(delivery.agentCopies, 1, direction);
  assert.equal(delivery.humanCopies, 1, direction);
  return {
    ...flags,
    agentCopies: delivery.agentCopies,
    humanCopies: delivery.humanCopies,
  };
}
assert.equal(restarted.redispatched, false);
assert.ok(restarted.messages >= 5);
const copies = {
  assignmentReply: created.replyCopies,
  followup: created.parentMessageCopies,
  humanAttachment: created.humanAttachmentCopies,
  restoredHumanAttachment: restarted.humanCopies,
};
for (const [name, count] of Object.entries(copies))
  assert.equal(count, 1, name);

const { adapterVersion, nativeVersion, instructionVersion } =
  connection.installation;
console.log(
  JSON.stringify(
    {
      provider: created.provider,
      adapterVersion,
      nativeVersion,
      instructionVersion,
      toolsDiscovered: connection.toolsDiscovered,
      ordinaryChild: created.ordinaryChild,
      nativeSubagents: created.nativeSubagents,
      childModelSwitch: created.modelChanged,
      questionAnswer: created.questionAnswer,
      workerToLead: verifySteering("workerToLead"),
      leadToWorker: verifySteering("leadToWorker"),
      copies,
      peers: { siblingCopies: peers.siblingCopies, ...isolated },
      project: { model: lifecycle.model.model, ...project },
      recovery: {
        ...recovered,
        interrupted: recovery.interrupted,
        cancelled: recovery.cancelled,
        resumedCopies: recovery.resumedCopies,
        deletedConversations: recovery.deletedConversations,
      },
      image: {
        model: image.model.model,
        ...forwarded,
        describedBackgroundAndShape: true,
        extraTextMessages: image.extraTextMessages,
      },
      messagesAfterRestart: restarted.messages,
      redispatched: restarted.redispatched,
    },
    null,
    2,
  ),
);
