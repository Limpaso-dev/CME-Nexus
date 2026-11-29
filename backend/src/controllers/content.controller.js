import { prisma } from "../config/db.js";
import { isValidId } from "../utils/ids.js";
import { serializeContent } from "../utils/serializers.js";
import { uploadBufferToCloudinary } from "../utils/uploadToCloudinary.js";

const CONTENT_TYPES = new Set(["video", "pdf", "document", "notes"]);
const LEARNING_MODES = new Set(["session", "course"]);

const orderedModules = { modules: { orderBy: { position: "asc" } } };
const contentInclude = {
  createdBy: { select: { id: true, name: true, email: true } },
  ...orderedModules
};

const parseBoolean = (value) => {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "string") {
    if (value.toLowerCase() === "true") {
      return true;
    }

    if (value.toLowerCase() === "false") {
      return false;
    }
  }

  return null;
};

const normalizeKeywords = (value) => {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }

  if (typeof value === "string") {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }

  return [];
};

const parseModules = (value) => {
  if (value == null || value === "") {
    return [];
  }

  const rawValue = typeof value === "string" ? JSON.parse(value) : value;
  if (!Array.isArray(rawValue)) {
    throw new Error("modules must be an array");
  }

  return rawValue
    .map((module) => {
      const parsedModule = {
        title: String(module?.title || "").trim(),
        content: String(module?.content || "").trim(),
        resourceUrl: String(module?.resourceUrl || "").trim(),
        estimatedMinutes: Math.max(1, Number(module?.estimatedMinutes) || 5)
      };

      if (isValidId(module?._id)) {
        parsedModule._id = module._id;
      }

      return parsedModule;
    })
    .filter((module) => module.title);
};

const validateContentPayload = (payload, { partial = false } = {}) => {
  const errors = [];
  const data = {};

  const assignString = (field, { required = false } = {}) => {
    if (payload[field] == null || payload[field] === "") {
      if (required && !partial) {
        errors.push(`${field} is required`);
      }
      return;
    }

    if (typeof payload[field] !== "string") {
      errors.push(`${field} must be a string`);
      return;
    }

    data[field] = payload[field].trim();
  };

  assignString("title", { required: true });
  assignString("description");
  assignString("discipline");
  assignString("topic");
  assignString("speaker");
  assignString("summary");
  assignString("fileUrl");

  if (payload.keywords !== undefined) {
    data.keywords = normalizeKeywords(payload.keywords);
  }

  if (payload.learningMode !== undefined) {
    if (!LEARNING_MODES.has(payload.learningMode)) {
      errors.push("learningMode must be session or course");
    } else {
      data.learningMode = payload.learningMode;
    }
  } else if (!partial) {
    data.learningMode = "session";
  }

  if (payload.credits !== undefined) {
    const credits = Number(payload.credits);
    if (!Number.isFinite(credits) || credits < 0) {
      errors.push("credits must be a non-negative number");
    } else {
      data.credits = credits;
    }
  }

  if (payload.minCompletionMinutes !== undefined) {
    const minCompletionMinutes = Number(payload.minCompletionMinutes);
    if (!Number.isFinite(minCompletionMinutes) || minCompletionMinutes < 1) {
      errors.push("minCompletionMinutes must be at least 1 minute");
    } else {
      data.minCompletionMinutes = minCompletionMinutes;
    }
  }

  if (payload.contentType !== undefined) {
    if (!CONTENT_TYPES.has(payload.contentType)) {
      errors.push("contentType must be one of video, pdf, document, or notes");
    } else {
      data.contentType = payload.contentType;
    }
  } else if (!partial) {
    errors.push("contentType is required");
  }

  if (payload.eventDate !== undefined && payload.eventDate !== "") {
    const eventDate = new Date(payload.eventDate);
    if (Number.isNaN(eventDate.getTime())) {
      errors.push("eventDate must be a valid date");
    } else {
      data.eventDate = eventDate;
    }
  }

  if (payload.isLiveEvent !== undefined) {
    const isLiveEvent = parseBoolean(payload.isLiveEvent);
    if (isLiveEvent === null) {
      errors.push("isLiveEvent must be true or false");
    } else {
      data.isLiveEvent = isLiveEvent;
    }
  }

  if (payload.archivedAt !== undefined) {
    if (payload.archivedAt === null || payload.archivedAt === "") {
      data.archivedAt = null;
    } else {
      const archivedAt = new Date(payload.archivedAt);
      if (Number.isNaN(archivedAt.getTime())) {
        errors.push("archivedAt must be a valid date");
      } else {
        data.archivedAt = archivedAt;
      }
    }
  }

  if (payload.modules !== undefined) {
    try {
      data.modules = parseModules(payload.modules);
    } catch {
      errors.push("modules must be valid JSON");
    }
  }

  return { errors, data };
};

// Query-string values can arrive as arrays (?topic=a&topic=b); use the first one.
const queryString = (value) => {
  if (Array.isArray(value)) {
    return typeof value[0] === "string" ? value[0] : "";
  }

  return typeof value === "string" ? value : "";
};

// Match user input literally inside LIKE/ILIKE patterns.
const escapeLike = (value) => value.replace(/[\\%_]/g, (character) => `\\${character}`);

const findContentIdsByKeyword = async (pattern) => {
  const rows = await prisma.$queryRaw`
    SELECT id FROM content
    WHERE EXISTS (
      SELECT 1 FROM unnest(keywords) AS keyword
      WHERE keyword ILIKE ${`%${pattern}%`}
    )`;

  return rows.map((row) => row.id);
};

const buildContentQuery = async (query) => {
  const where = {};

  const discipline = queryString(query.discipline).trim();
  const topic = queryString(query.topic).trim();
  const speaker = queryString(query.speaker).trim();
  const contentType = queryString(query.contentType);
  const learningMode = queryString(query.learningMode);
  const search = queryString(query.search);
  const dateFrom = queryString(query.dateFrom);
  const dateTo = queryString(query.dateTo);
  const creditsMin = queryString(query.creditsMin);
  const creditsMax = queryString(query.creditsMax);
  const archived = queryString(query.archived);

  if (discipline) {
    where.discipline = { equals: discipline, mode: "insensitive" };
  }

  if (topic) {
    where.topic = { contains: escapeLike(topic), mode: "insensitive" };
  }

  if (speaker) {
    where.speaker = { contains: escapeLike(speaker), mode: "insensitive" };
  }

  if (contentType && CONTENT_TYPES.has(contentType)) {
    where.contentType = contentType;
  }

  if (learningMode && LEARNING_MODES.has(learningMode)) {
    where.learningMode = learningMode;
  }

  if (search) {
    const pattern = escapeLike(search);
    const contains = { contains: pattern, mode: "insensitive" };
    const keywordMatches = await findContentIdsByKeyword(pattern);

    where.OR = [
      { title: contains },
      { description: contains },
      { topic: contains },
      { speaker: contains },
      { summary: contains },
      { modules: { some: { OR: [{ title: contains }, { content: contains }] } } },
      ...(keywordMatches.length > 0 ? [{ id: { in: keywordMatches } }] : [])
    ];
  }

  if (dateFrom || dateTo) {
    const eventDate = {};

    if (dateFrom) {
      const fromDate = new Date(dateFrom);
      if (!Number.isNaN(fromDate.getTime())) {
        eventDate.gte = fromDate;
      }
    }

    if (dateTo) {
      const toDate = new Date(dateTo);
      if (!Number.isNaN(toDate.getTime())) {
        eventDate.lte = toDate;
      }
    }

    if (Object.keys(eventDate).length > 0) {
      where.eventDate = eventDate;
    }
  }

  if (creditsMin || creditsMax) {
    const credits = {};

    if (creditsMin) {
      const min = Number(creditsMin);
      if (Number.isFinite(min)) {
        credits.gte = min;
      }
    }

    if (creditsMax) {
      const max = Number(creditsMax);
      if (Number.isFinite(max)) {
        credits.lte = max;
      }
    }

    if (Object.keys(credits).length > 0) {
      where.credits = credits;
    }
  }

  if (archived === "true") {
    where.archivedAt = { not: null };
  }

  if (archived === "false") {
    where.archivedAt = null;
  }

  return where;
};

const parseSort = (sortParam) => {
  switch (sortParam) {
    case "title":
      return [{ title: "asc" }];
    case "credits":
      return [{ credits: "desc" }, { createdAt: "desc" }];
    case "eventDate":
      return [{ eventDate: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }];
    default:
      return [{ createdAt: "desc" }];
  }
};

const validateModeSpecificRequirements = (content) => {
  const modules = Array.isArray(content.modules) ? content.modules : [];
  const attachments = Array.isArray(content.attachments) ? content.attachments : [];

  if (content.learningMode === "course" && modules.length === 0) {
    return "Course content requires at least one module";
  }

  if (
    content.learningMode !== "course" &&
    !content.fileUrl &&
    !content.primaryAsset &&
    attachments.length === 0
  ) {
    return "Session content requires a file upload, attachment, or external URL";
  }

  if (content.isLiveEvent && !content.eventDate) {
    return "eventDate is required for live CME events";
  }

  return null;
};

const uploadIncomingFiles = async (files = {}) => {
  const primaryAssetFile = files?.primaryAsset?.[0];
  const thumbnailAssetFile = files?.thumbnailAsset?.[0];
  const attachmentFiles = files?.attachments || [];

  const [primaryAsset, thumbnailAsset, attachments] = await Promise.all([
    primaryAssetFile
      ? uploadBufferToCloudinary(primaryAssetFile, "cme-nexus/primary")
      : Promise.resolve(null),
    thumbnailAssetFile
      ? uploadBufferToCloudinary(thumbnailAssetFile, "cme-nexus/thumbnails")
      : Promise.resolve(null),
    attachmentFiles.length > 0
      ? Promise.all(
          attachmentFiles.map((file) =>
            uploadBufferToCloudinary(file, "cme-nexus/attachments")
          )
        )
      : Promise.resolve([])
  ]);

  return { primaryAsset, thumbnailAsset, attachments };
};

const moduleFields = (module, position) => ({
  title: module.title,
  content: module.content,
  resourceUrl: module.resourceUrl,
  estimatedMinutes: module.estimatedMinutes,
  position
});

/**
 * Replace a content item's modules with the submitted list, in order.
 * Submitted modules that carry the ID of one of this item's modules are
 * updated in place (keeping learners' progress); the rest are created.
 * Modules left out are deleted, together with their module progress.
 */
const syncModules = async (tx, contentId, existingModules, incomingModules) => {
  const existingIds = new Set(existingModules.map((module) => module.id));
  const keptIds = incomingModules
    .filter((module) => module._id && existingIds.has(module._id))
    .map((module) => module._id);

  await tx.contentModule.deleteMany({
    where: { contentId, id: { notIn: keptIds } }
  });

  for (const [position, module] of incomingModules.entries()) {
    if (module._id && existingIds.has(module._id)) {
      await tx.contentModule.update({
        where: { id: module._id },
        data: moduleFields(module, position)
      });
    } else {
      await tx.contentModule.create({
        data: { ...moduleFields(module, position), contentId }
      });
    }
  }
};

const assetList = (value) => (Array.isArray(value) ? value : []);

export const createContent = async (req, res) => {
  try {
    const { errors, data } = validateContentPayload(req.body);

    if (errors.length > 0) {
      return res.status(400).json({ message: "Invalid content payload", errors });
    }

    const files = req.files || {};
    const { modules = [], ...fields } = data;

    // Check the session/course rules before uploading, so a rejected request
    // does not leave orphaned files in Cloudinary.
    const modeError = validateModeSpecificRequirements({
      ...fields,
      modules,
      primaryAsset: files.primaryAsset?.[0] ? true : null,
      attachments: files.attachments || []
    });
    if (modeError) {
      return res.status(400).json({ message: modeError });
    }

    const uploadedAssets = await uploadIncomingFiles(files);

    const content = await prisma.content.create({
      data: {
        ...fields,
        ...(uploadedAssets.primaryAsset ? { primaryAsset: uploadedAssets.primaryAsset } : {}),
        ...(uploadedAssets.thumbnailAsset ? { thumbnailAsset: uploadedAssets.thumbnailAsset } : {}),
        attachments: uploadedAssets.attachments,
        archivedAt: data.isLiveEvent ? null : data.archivedAt ?? null,
        createdBy: { connect: { id: req.user.id } },
        modules: {
          create: modules.map((module, position) => moduleFields(module, position))
        }
      },
      include: orderedModules
    });

    return res.status(201).json(serializeContent(content));
  } catch (err) {
    console.error("Create content error:", err);
    return res.status(500).json({
      message: err.message || "Failed to create content"
    });
  }
};

export const getAllContent = async (req, res) => {
  try {
    const where = await buildContentQuery(req.query);
    const orderBy = parseSort(queryString(req.query.sort));
    const requestedLimit = Math.trunc(Number(queryString(req.query.limit))) || 50;
    const limit = Math.min(Math.max(requestedLimit, 1), 100);

    const data = await prisma.content.findMany({
      where,
      orderBy,
      take: limit,
      include: contentInclude
    });

    return res.json(data.map(serializeContent));
  } catch (err) {
    console.error("Fetch content error:", err);
    return res.status(500).json({ message: "Failed to fetch content" });
  }
};

export const getSingleContent = async (req, res) => {
  try {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: "Invalid content id" });
    }

    const content = await prisma.content.findUnique({
      where: { id: req.params.id },
      include: contentInclude
    });

    if (!content) {
      return res.status(404).json({ message: "Content not found" });
    }

    return res.json(serializeContent(content));
  } catch (err) {
    console.error("Get single content error:", err);
    return res.status(500).json({ message: "Failed to fetch content" });
  }
};

export const updateContent = async (req, res) => {
  try {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: "Invalid content id" });
    }

    const { errors, data } = validateContentPayload(req.body, { partial: true });
    if (errors.length > 0) {
      return res.status(400).json({ message: "Invalid content payload", errors });
    }

    const existing = await prisma.content.findUnique({
      where: { id: req.params.id },
      include: orderedModules
    });
    if (!existing) {
      return res.status(404).json({ message: "Content not found" });
    }

    const files = req.files || {};
    const { modules: incomingModules, ...fields } = data;

    // Validate the would-be result before uploading anything.
    const candidate = { ...existing, ...fields };
    if (incomingModules !== undefined) {
      candidate.modules = incomingModules;
    }
    if (files.primaryAsset?.[0]) {
      candidate.primaryAsset = true;
    }
    if (files.attachments?.length) {
      candidate.attachments = [...assetList(existing.attachments), ...files.attachments];
    }

    const modeError = validateModeSpecificRequirements(candidate);
    if (modeError) {
      return res.status(400).json({ message: modeError });
    }

    const uploadedAssets = await uploadIncomingFiles(files);

    const updateData = { ...fields };

    if (uploadedAssets.primaryAsset) {
      updateData.primaryAsset = uploadedAssets.primaryAsset;
    }

    if (uploadedAssets.thumbnailAsset) {
      updateData.thumbnailAsset = uploadedAssets.thumbnailAsset;
    }

    if (uploadedAssets.attachments.length > 0) {
      updateData.attachments = [...assetList(existing.attachments), ...uploadedAssets.attachments];
    }

    if (candidate.isLiveEvent) {
      updateData.archivedAt = null;
    }

    const content = await prisma.$transaction(async (tx) => {
      if (incomingModules !== undefined) {
        await syncModules(tx, existing.id, existing.modules, incomingModules);
      }

      return tx.content.update({
        where: { id: existing.id },
        data: updateData,
        include: orderedModules
      });
    });

    return res.json(serializeContent(content));
  } catch (err) {
    console.error("Update content error:", err);
    return res.status(500).json({
      message: err.message || "Failed to update content"
    });
  }
};

export const deleteContent = async (req, res) => {
  try {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: "Invalid content id" });
    }

    // Modules, progress and discussions are removed by ON DELETE CASCADE;
    // certificates keep their record with content_id set to NULL.
    await prisma.content.delete({ where: { id: req.params.id } });

    return res.json({ message: "Content deleted successfully" });
  } catch (err) {
    if (err?.code === "P2025") {
      return res.status(404).json({ message: "Content not found" });
    }

    console.error("Delete content error:", err);
    return res.status(500).json({ message: "Failed to delete content" });
  }
};
