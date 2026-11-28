// One-time copy of CME Nexus data from MongoDB to PostgreSQL.
//
//   npm run migrate:mongo -- --dry-run        read MongoDB and report what would be copied
//   npm run migrate:mongo                     copy into an empty PostgreSQL database
//   npm run migrate:mongo -- --reset-target   empty the PostgreSQL tables first, then copy
//
// Source: MONGO_URI (database name from the URI, or MONGO_DB_NAME).
// Target: DATABASE_URL, already migrated with `npm run db:deploy`.
//
// MongoDB is only read, never changed. IDs are preserved: every ObjectId becomes
// the same 24-character hex string in PostgreSQL, so content URLs, existing login
// tokens and certificate QR codes keep working. Password hashes are copied as-is.
// Everything is written in one transaction: either all of it lands or none of it.
import "dotenv/config";
import crypto from "crypto";
import { MongoClient } from "mongodb";
import { prisma } from "../src/config/db.js";

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has("--dry-run");
const RESET_TARGET = args.has("--reset-target");
const BATCH_SIZE = 1000;

const CONTENT_TYPES = new Set(["video", "pdf", "document", "notes"]);
const COLLECTIONS = {
  users: "users",
  content: "contents",
  progress: "progresses",
  certificates: "certificates",
  discussions: "discussions"
};

const warnings = [];
const warn = (message) => warnings.push(message);

// ---------- value helpers ----------

const idOf = (value) => (value == null ? null : String(value));
const isDate = (value) => value instanceof Date && !Number.isNaN(value.getTime());
const dateOr = (value, fallback) => (isDate(value) ? value : fallback);
const text = (value, fallback = "") => (typeof value === "string" ? value : fallback);
const optionalText = (value) => (typeof value === "string" ? value : null);
const numberOr = (value, fallback) => {
  const parsed = typeof value === "number" ? value : Number(value);
  return value !== null && value !== "" && Number.isFinite(parsed) ? parsed : fallback;
};

const timestamps = (doc) => {
  const createdAt = dateOr(doc.createdAt, doc._id?.getTimestamp?.() ?? new Date());
  return { createdAt, updatedAt: dateOr(doc.updatedAt, createdAt) };
};

const asset = (value) => {
  if (!value || typeof value !== "object" || typeof value.url !== "string" || !value.url) {
    return null;
  }

  return {
    url: value.url,
    publicId: text(value.publicId),
    resourceType: text(value.resourceType),
    originalName: text(value.originalName),
    mimeType: text(value.mimeType),
    size: numberOr(value.size, 0)
  };
};

const withoutNulls = (row, keys) => {
  for (const key of keys) {
    if (row[key] === null) {
      delete row[key];
    }
  }
  return row;
};

// ---------- transforms ----------

const transformUsers = (docs) => {
  const rows = [];
  const seenEmails = new Set();

  for (const doc of docs) {
    const id = idOf(doc._id);
    const email = text(doc.email).trim().toLowerCase();

    if (!email || typeof doc.password !== "string" || !doc.password) {
      warn(`user ${id}: skipped, missing email or password hash`);
      continue;
    }

    if (seenEmails.has(email)) {
      warn(`user ${id}: skipped, duplicate email ${email}`);
      continue;
    }
    seenEmails.add(email);

    rows.push({
      id,
      name: text(doc.name).trim() || email,
      email,
      password: doc.password,
      role: doc.role === "admin" ? "admin" : "user",
      profession: text(doc.profession),
      organization: text(doc.organization),
      totalCredits: numberOr(doc.totalCredits, 0),
      ...timestamps(doc)
    });
  }

  return rows;
};

const transformContent = (docs, userIds) => {
  const rows = [];
  const modules = [];
  const modulesByContent = new Map();
  const seenModuleIds = new Set();

  for (const doc of docs) {
    const id = idOf(doc._id);
    const createdById = idOf(doc.createdBy);
    const title = text(doc.title).trim();

    if (!title) {
      warn(`content ${id}: skipped, no title`);
      continue;
    }

    if (!CONTENT_TYPES.has(doc.contentType)) {
      warn(`content ${id}: skipped, unknown contentType "${doc.contentType}"`);
      continue;
    }

    if (!userIds.has(createdById)) {
      warn(`content ${id}: skipped, creator ${createdById} not found`);
      continue;
    }

    const contentModules = (Array.isArray(doc.modules) ? doc.modules : [])
      .filter((module) => text(module?.title).trim())
      .map((module, position) => {
        let moduleId = idOf(module._id);
        if (!moduleId || seenModuleIds.has(moduleId)) {
          moduleId = crypto.randomUUID();
        }
        seenModuleIds.add(moduleId);

        return {
          id: moduleId,
          contentId: id,
          position,
          title: text(module.title).trim(),
          content: text(module.content),
          resourceUrl: text(module.resourceUrl),
          estimatedMinutes: Math.max(1, numberOr(module.estimatedMinutes, 5))
        };
      });

    modules.push(...contentModules);
    modulesByContent.set(id, new Map(contentModules.map((module) => [module.id, module])));

    rows.push(
      withoutNulls(
        {
          id,
          title,
          description: text(doc.description),
          discipline: optionalText(doc.discipline),
          topic: optionalText(doc.topic),
          speaker: optionalText(doc.speaker),
          summary: text(doc.summary),
          keywords: (Array.isArray(doc.keywords) ? doc.keywords : [])
            .map((keyword) => String(keyword).trim())
            .filter(Boolean),
          eventDate: dateOr(doc.eventDate, null),
          learningMode: doc.learningMode === "course" ? "course" : "session",
          fileUrl: text(doc.fileUrl),
          primaryAsset: asset(doc.primaryAsset),
          thumbnailAsset: asset(doc.thumbnailAsset),
          attachments: (Array.isArray(doc.attachments) ? doc.attachments : [])
            .map(asset)
            .filter(Boolean),
          credits: Math.max(0, numberOr(doc.credits, 0)),
          minCompletionMinutes: Math.max(1, numberOr(doc.minCompletionMinutes, 10)),
          contentType: doc.contentType,
          isLiveEvent: doc.isLiveEvent === true,
          archivedAt: dateOr(doc.archivedAt, null),
          createdById,
          ...timestamps(doc)
        },
        ["primaryAsset", "thumbnailAsset"]
      )
    );
  }

  return { rows, modules, modulesByContent };
};

const transformProgress = (docs, userIds, modulesByContent) => {
  const rows = [];
  const moduleRows = [];
  const seenPairs = new Set();
  let orphaned = 0;

  for (const doc of docs) {
    const id = idOf(doc._id);
    const userId = idOf(doc.userId);
    const contentId = idOf(doc.contentId);

    if (!userIds.has(userId) || !modulesByContent.has(contentId)) {
      orphaned += 1;
      continue;
    }

    const pair = `${userId}:${contentId}`;
    if (seenPairs.has(pair)) {
      warn(`progress ${id}: skipped, duplicate record for the same learner and content`);
      continue;
    }
    seenPairs.add(pair);

    const { createdAt, updatedAt } = timestamps(doc);
    const moduleMap = modulesByContent.get(contentId);
    const entries = new Map();

    for (const entry of Array.isArray(doc.moduleProgress) ? doc.moduleProgress : []) {
      const moduleId = idOf(entry?.moduleId);
      if (!moduleMap.has(moduleId) || entries.has(moduleId)) {
        continue;
      }

      entries.set(moduleId, {
        id: crypto.randomUUID(),
        progressId: id,
        moduleId,
        secondsSpent: Math.max(0, numberOr(entry.secondsSpent, 0)),
        completed: entry.completed === true,
        completedAt: dateOr(entry.completedAt, null)
      });
    }

    // Older records list finished modules only in completedModuleIds: keep them finished.
    for (const rawId of Array.isArray(doc.completedModuleIds) ? doc.completedModuleIds : []) {
      const moduleId = idOf(rawId);
      const module = moduleMap.get(moduleId);
      if (!module) {
        continue;
      }

      const requiredSeconds = Math.max(1, module.estimatedMinutes) * 60;
      const entry = entries.get(moduleId);

      if (!entry) {
        entries.set(moduleId, {
          id: crypto.randomUUID(),
          progressId: id,
          moduleId,
          secondsSpent: requiredSeconds,
          completed: true,
          completedAt: updatedAt
        });
      } else if (!entry.completed) {
        entry.completed = true;
        entry.secondsSpent = Math.max(entry.secondsSpent, requiredSeconds);
        entry.completedAt = entry.completedAt ?? updatedAt;
      }
    }

    moduleRows.push(...entries.values());
    rows.push({
      id,
      userId,
      contentId,
      completed: doc.completed === true,
      lastReadModuleId: text(idOf(doc.lastReadModuleId) ?? ""),
      engagementSeconds: Math.max(0, numberOr(doc.engagementSeconds, 0)),
      percentComplete: Math.round(Math.min(100, Math.max(0, numberOr(doc.percentComplete, 0)))),
      completedAt: dateOr(doc.completedAt, null),
      createdAt,
      updatedAt
    });
  }

  if (orphaned > 0) {
    warn(`progress: ${orphaned} record(s) skipped because their learner or content no longer exists`);
  }

  return { rows, moduleRows };
};

const transformCertificates = (docs, userIds, contentIds) => {
  const rows = [];
  const seenCodes = new Set();
  const seenPairs = new Set();

  for (const doc of docs) {
    const id = idOf(doc._id);
    const code = text(doc.certificateId).trim();
    const userId = idOf(doc.userId);
    const rawContentId = idOf(doc.contentId);
    const contentId = contentIds.has(rawContentId) ? rawContentId : null;

    if (!code || seenCodes.has(code)) {
      warn(`certificate ${id}: skipped, missing or duplicate certificate code`);
      continue;
    }

    if (!userIds.has(userId)) {
      warn(`certificate ${code}: skipped, holder ${userId} not found`);
      continue;
    }

    if (contentId) {
      const pair = `${userId}:${contentId}`;
      if (seenPairs.has(pair)) {
        warn(`certificate ${code}: skipped, learner already has a certificate for this content`);
        continue;
      }
      seenPairs.add(pair);
    } else if (rawContentId) {
      warn(`certificate ${code}: kept without content (content ${rawContentId} no longer exists)`);
    }

    seenCodes.add(code);
    const { createdAt, updatedAt } = timestamps(doc);
    rows.push({
      id,
      certificateId: code,
      userId,
      contentId,
      issuedAt: dateOr(doc.issuedAt, createdAt),
      createdAt,
      updatedAt
    });
  }

  return rows;
};

/** Returns discussion rows grouped by thread depth, so parents are inserted before replies. */
const transformDiscussions = (docs, userIds, contentIds) => {
  const byId = new Map();
  let orphaned = 0;

  for (const doc of docs) {
    const id = idOf(doc._id);
    const contentId = idOf(doc.contentId);
    const userId = idOf(doc.userId);

    if (!contentIds.has(contentId) || !userIds.has(userId)) {
      orphaned += 1;
      continue;
    }

    byId.set(id, {
      id,
      contentId,
      userId,
      parentId: idOf(doc.parentId),
      message: text(doc.message),
      ...timestamps(doc)
    });
  }

  if (orphaned > 0) {
    warn(`discussions: ${orphaned} post(s) skipped because their content or author no longer exists`);
  }

  // A reply whose parent is missing (or on other content) becomes a top-level post,
  // which is how the API already displayed it.
  for (const row of byId.values()) {
    const parent = row.parentId ? byId.get(row.parentId) : null;
    if (!parent || parent.contentId !== row.contentId) {
      row.parentId = null;
    }
  }

  const depthOf = (row, seen = new Set()) => {
    if (!row.parentId) {
      return 0;
    }
    if (seen.has(row.id)) {
      row.parentId = null; // break a corrupt reply cycle
      return 0;
    }
    seen.add(row.id);
    return 1 + depthOf(byId.get(row.parentId), seen);
  };

  const levels = [];
  for (const row of byId.values()) {
    const depth = depthOf(row);
    (levels[depth] ||= []).push(row);
  }

  return levels.filter(Boolean);
};

// ---------- main ----------

const insertInBatches = async (delegate, rows) => {
  for (let start = 0; start < rows.length; start += BATCH_SIZE) {
    await delegate.createMany({ data: rows.slice(start, start + BATCH_SIZE) });
  }
};

const main = async () => {
  if (!process.env.MONGO_URI) {
    throw new Error("MONGO_URI is missing (the MongoDB source)");
  }
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is missing (the PostgreSQL target)");
  }

  const mongo = new MongoClient(process.env.MONGO_URI);
  await mongo.connect();

  try {
    const db = process.env.MONGO_DB_NAME ? mongo.db(process.env.MONGO_DB_NAME) : mongo.db();
    console.log(`Reading MongoDB database "${db.databaseName}"${DRY_RUN ? " (dry run)" : ""}`);

    const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
    const read = async (key) => {
      const name = COLLECTIONS[key];
      if (!existing.has(name)) {
        warn(`collection "${name}" not found in MongoDB; nothing to copy for ${key}`);
        return [];
      }
      return db.collection(name).find({}).toArray();
    };

    const source = {
      users: await read("users"),
      content: await read("content"),
      progress: await read("progress"),
      certificates: await read("certificates"),
      discussions: await read("discussions")
    };

    const users = transformUsers(source.users);
    const userIds = new Set(users.map((row) => row.id));
    const content = transformContent(source.content, userIds);
    const contentIds = new Set(content.rows.map((row) => row.id));
    const progress = transformProgress(source.progress, userIds, content.modulesByContent);
    const certificates = transformCertificates(source.certificates, userIds, contentIds);
    const discussionLevels = transformDiscussions(source.discussions, userIds, contentIds);
    const discussionCount = discussionLevels.reduce((sum, level) => sum + level.length, 0);

    const plan = [
      ["users", source.users.length, users.length],
      ["content", source.content.length, content.rows.length],
      ["content modules", "-", content.modules.length],
      ["progress", source.progress.length, progress.rows.length],
      ["module progress", "-", progress.moduleRows.length],
      ["certificates", source.certificates.length, certificates.length],
      ["discussions", source.discussions.length, discussionCount]
    ];

    console.log("\nrecords              in MongoDB   to PostgreSQL");
    for (const [name, inMongo, toPostgres] of plan) {
      console.log(`${name.padEnd(20)} ${String(inMongo).padStart(10)}   ${String(toPostgres).padStart(13)}`);
    }

    if (warnings.length > 0) {
      console.log(`\n${warnings.length} note(s):`);
      warnings.forEach((message) => console.log(`  - ${message}`));
    }

    if (DRY_RUN) {
      console.log("\nDry run: nothing was written.");
      return;
    }

    const [userCount, contentCount] = await Promise.all([prisma.user.count(), prisma.content.count()]);
    if ((userCount > 0 || contentCount > 0) && !RESET_TARGET) {
      throw new Error(
        `PostgreSQL already holds ${userCount} user(s) and ${contentCount} content item(s). ` +
          "Re-run with --reset-target to empty it first."
      );
    }

    await prisma.$transaction(
      async (tx) => {
        if (RESET_TARGET) {
          await tx.$executeRaw`TRUNCATE TABLE "discussions", "certificates", "module_progress", "progress", "content_modules", "content", "users"`;
        }

        await insertInBatches(tx.user, users);
        await insertInBatches(tx.content, content.rows);
        await insertInBatches(tx.contentModule, content.modules);
        await insertInBatches(tx.progress, progress.rows);
        await insertInBatches(tx.moduleProgress, progress.moduleRows);
        await insertInBatches(tx.certificate, certificates);
        for (const level of discussionLevels) {
          await insertInBatches(tx.discussion, level);
        }
      },
      { timeout: 10 * 60 * 1000, maxWait: 30 * 1000 }
    );

    const counts = await Promise.all([
      prisma.user.count(),
      prisma.content.count(),
      prisma.contentModule.count(),
      prisma.progress.count(),
      prisma.moduleProgress.count(),
      prisma.certificate.count(),
      prisma.discussion.count()
    ]);
    const expected = plan.map((row) => row[2]);
    const mismatches = plan.filter((row, index) => counts[index] !== expected[index]);

    console.log(`\nCopied: ${plan.map((row, index) => `${row[0]} ${counts[index]}`).join(", ")}.`);
    if (mismatches.length > 0) {
      throw new Error(`Row counts differ from the plan for: ${mismatches.map((row) => row[0]).join(", ")}`);
    }
    console.log("Row counts match. MongoDB was not modified.");
  } finally {
    await mongo.close();
  }
};

try {
  await main();
} catch (error) {
  console.error(`\nMigration failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
