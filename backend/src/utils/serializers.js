/**
 * Shape Prisma records like the former Mongoose documents so the REST API
 * contract stays unchanged for the frontend: `id` is returned as `_id`, and
 * included relations appear where Mongoose used to populate a reference.
 */

const withMongoId = (record) => {
  if (!record) {
    return null;
  }

  const { id, ...rest } = record;
  return { _id: id, ...rest };
};

export const serializeUser = (user) =>
  user && {
    _id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    profession: user.profession,
    organization: user.organization,
    totalCredits: user.totalCredits,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt
  };

export const serializeModule = (module) => ({
  _id: module.id,
  title: module.title,
  content: module.content,
  resourceUrl: module.resourceUrl,
  estimatedMinutes: module.estimatedMinutes
});

export const serializeContent = (content) =>
  content && {
    _id: content.id,
    title: content.title,
    description: content.description,
    discipline: content.discipline,
    topic: content.topic,
    speaker: content.speaker,
    summary: content.summary,
    keywords: content.keywords,
    eventDate: content.eventDate,
    learningMode: content.learningMode,
    fileUrl: content.fileUrl,
    primaryAsset: content.primaryAsset,
    thumbnailAsset: content.thumbnailAsset,
    attachments: content.attachments,
    modules: (content.modules || []).map(serializeModule),
    credits: content.credits,
    minCompletionMinutes: content.minCompletionMinutes,
    contentType: content.contentType,
    isLiveEvent: content.isLiveEvent,
    archivedAt: content.archivedAt,
    createdBy: content.createdBy ? withMongoId(content.createdBy) : content.createdById,
    createdAt: content.createdAt,
    updatedAt: content.updatedAt
  };

/** A content record loaded with `select`, returned the way Mongoose populated it. */
export const serializeContentRef = (content) => {
  if (!content) {
    return null;
  }

  const { modules, ...rest } = content;
  return {
    ...withMongoId(rest),
    ...(modules ? { modules: modules.map(serializeModule) } : {})
  };
};

export const serializeProgress = (progress) => {
  const moduleProgress = progress.moduleProgress || [];

  return {
    _id: progress.id,
    userId: progress.userId,
    contentId:
      progress.content !== undefined ? serializeContentRef(progress.content) : progress.contentId,
    completed: progress.completed,
    completedModuleIds: moduleProgress
      .filter((entry) => entry.completed)
      .map((entry) => entry.moduleId),
    moduleProgress: moduleProgress.map((entry) => ({
      moduleId: entry.moduleId,
      secondsSpent: entry.secondsSpent,
      completed: entry.completed,
      completedAt: entry.completedAt
    })),
    lastReadModuleId: progress.lastReadModuleId,
    engagementSeconds: progress.engagementSeconds,
    percentComplete: progress.percentComplete,
    completedAt: progress.completedAt,
    createdAt: progress.createdAt,
    updatedAt: progress.updatedAt
  };
};

export const serializeCertificate = (certificate) => ({
  _id: certificate.id,
  userId: certificate.userId,
  contentId:
    certificate.content !== undefined
      ? serializeContentRef(certificate.content)
      : certificate.contentId,
  certificateId: certificate.certificateId,
  issuedAt: certificate.issuedAt,
  createdAt: certificate.createdAt,
  updatedAt: certificate.updatedAt
});

export const serializeDiscussion = (post) => ({
  _id: post.id,
  contentId: post.contentId,
  userId: post.user
    ? { _id: post.user.id, name: post.user.name, role: post.user.role }
    : post.userId,
  parentId: post.parentId,
  message: post.message,
  createdAt: post.createdAt,
  updatedAt: post.updatedAt
});
