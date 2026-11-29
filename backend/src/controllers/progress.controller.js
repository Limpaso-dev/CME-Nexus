import crypto from "crypto";
import { prisma } from "../config/db.js";
import { generateCertificate } from "../utils/generateCertificate.js";
import { isValidId } from "../utils/ids.js";
import { serializeProgress } from "../utils/serializers.js";

const MAX_TRACKED_SECONDS_PER_REQUEST = 30;

const progressInclude = { moduleProgress: true };
const orderedModules = { modules: { orderBy: { position: "asc" } } };

const clampTrackedSeconds = (value) => {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return 0;
  }

  return Math.min(Math.round(seconds), MAX_TRACKED_SECONDS_PER_REQUEST);
};

const getSessionRequirementSeconds = (content) =>
  Math.max(1, Number(content.minCompletionMinutes) || 10) * 60;

const getModuleRequirementSeconds = (module) =>
  Math.max(1, Number(module.estimatedMinutes) || 5) * 60;

const getCompletedModuleIds = (record) =>
  record.moduleProgress.filter((entry) => entry.completed).map((entry) => entry.moduleId);

const calculatePercentComplete = (record, content) => {
  const moduleCount = content.modules.length;

  if (moduleCount > 0) {
    const totalProgress = content.modules.reduce((sum, module) => {
      const moduleProgress = record.moduleProgress.find((entry) => entry.moduleId === module.id);
      const ratio = moduleProgress
        ? Math.min(moduleProgress.secondsSpent / getModuleRequirementSeconds(module), 1)
        : 0;

      return sum + ratio;
    }, 0);

    return Math.round((totalProgress / moduleCount) * 100);
  }

  const requiredSeconds = getSessionRequirementSeconds(content);
  return record.completed
    ? 100
    : Math.round(Math.min(record.engagementSeconds / requiredSeconds, 1) * 100);
};

const withSnapshot = (record, content) => ({
  ...record,
  percentComplete: calculatePercentComplete(record, content)
});

const findOrCreateProgress = async (userId, contentId) => {
  const where = { userId_contentId: { userId, contentId } };
  const existing = await prisma.progress.findUnique({ where, include: progressInclude });
  if (existing) {
    return existing;
  }

  try {
    return await prisma.progress.create({
      data: { userId, contentId },
      include: progressInclude
    });
  } catch (error) {
    // Another request created it first.
    if (error?.code === "P2002") {
      return prisma.progress.findUnique({ where, include: progressInclude });
    }
    throw error;
  }
};

const rejectAdminTracking = (req, res) => {
  if (req.user?.role === "admin") {
    res.status(403).json({
      message: "Admins can view content, but learner progress is not tracked for admin accounts"
    });
    return true;
  }

  return false;
};

export const markModuleRead = async (req, res) => {
  try {
    if (rejectAdminTracking(req, res)) {
      return;
    }

    const { contentId, moduleId, seconds } = req.body;
    const userId = req.user.id;

    if (!isValidId(contentId)) {
      return res.status(400).json({ message: "Invalid content id" });
    }

    const content = await prisma.content.findUnique({
      where: { id: contentId },
      include: orderedModules
    });
    if (!content) {
      return res.status(404).json({ message: "Content not found" });
    }

    const currentModule = content.modules.find((module) => module.id === moduleId);
    if (!currentModule) {
      return res.status(404).json({ message: "Module not found" });
    }

    const trackedSeconds = clampTrackedSeconds(seconds || 15);
    if (!trackedSeconds) {
      return res.status(400).json({ message: "A valid engagement duration is required" });
    }

    const record = await findOrCreateProgress(userId, contentId);
    const requiredSeconds = getModuleRequirementSeconds(currentModule);
    const previous = record.moduleProgress.find((entry) => entry.moduleId === moduleId) || {
      moduleId,
      secondsSpent: 0,
      completed: false,
      completedAt: null
    };

    let next = previous;
    if (!previous.completed) {
      const secondsSpent = Math.min(previous.secondsSpent + trackedSeconds, requiredSeconds);
      const completed = secondsSpent >= requiredSeconds;
      next = {
        ...previous,
        secondsSpent,
        completed,
        completedAt: completed ? previous.completedAt || new Date() : previous.completedAt
      };
    }

    const percentComplete = calculatePercentComplete(
      {
        ...record,
        moduleProgress: [
          ...record.moduleProgress.filter((entry) => entry.moduleId !== moduleId),
          next
        ]
      },
      content
    );

    const operations = [];
    if (!previous.completed) {
      const values = {
        secondsSpent: next.secondsSpent,
        completed: next.completed,
        completedAt: next.completedAt
      };

      operations.push(
        prisma.moduleProgress.upsert({
          where: { progressId_moduleId: { progressId: record.id, moduleId } },
          create: { progressId: record.id, moduleId, ...values },
          update: values
        })
      );
    }

    operations.push(
      prisma.progress.update({
        where: { id: record.id },
        data: { lastReadModuleId: moduleId, percentComplete },
        include: progressInclude
      })
    );

    const results = await prisma.$transaction(operations);
    const updated = results[results.length - 1];

    return res.json({
      message: next.completed
        ? "Module learning requirement completed"
        : "Module engagement tracked",
      progress: serializeProgress(updated)
    });
  } catch (error) {
    console.error("Module progress error:", error);
    return res.status(500).json({ message: "Server error" });
  }
};

export const trackEngagement = async (req, res) => {
  try {
    if (rejectAdminTracking(req, res)) {
      return;
    }

    const { contentId, seconds } = req.body;
    const userId = req.user.id;

    if (!isValidId(contentId)) {
      return res.status(400).json({ message: "Invalid content id" });
    }

    const content = await prisma.content.findUnique({
      where: { id: contentId },
      include: orderedModules
    });
    if (!content) {
      return res.status(404).json({ message: "Content not found" });
    }

    const trackedSeconds = clampTrackedSeconds(seconds || 15);
    if (!trackedSeconds) {
      return res.status(400).json({ message: "A valid engagement duration is required" });
    }

    const record = await findOrCreateProgress(userId, contentId);

    let { engagementSeconds } = record;
    if (content.learningMode !== "course") {
      engagementSeconds = Math.min(
        engagementSeconds + trackedSeconds,
        getSessionRequirementSeconds(content)
      );
    }

    const percentComplete = calculatePercentComplete({ ...record, engagementSeconds }, content);

    const updated = await prisma.progress.update({
      where: { id: record.id },
      data: { engagementSeconds, percentComplete },
      include: progressInclude
    });

    return res.json({
      message: "Learning engagement tracked",
      progress: serializeProgress(updated)
    });
  } catch (error) {
    console.error("Track engagement error:", error);
    return res.status(500).json({ message: "Server error" });
  }
};

const alreadyCompletedResponse = async (res, { userId, contentId, record, content }) => {
  const existingCertificate = await prisma.certificate.findFirst({
    where: { userId, contentId }
  });

  return res.json({
    message: "Already completed",
    alreadyCompleted: true,
    progress: serializeProgress(withSnapshot(record, content)),
    certificateId: existingCertificate?.certificateId ?? null
  });
};

export const markComplete = async (req, res) => {
  try {
    if (rejectAdminTracking(req, res)) {
      return;
    }

    const { contentId } = req.body;
    const userId = req.user.id;

    if (!isValidId(contentId)) {
      return res.status(400).json({ message: "Invalid content id" });
    }

    const [content, user] = await Promise.all([
      prisma.content.findUnique({ where: { id: contentId }, include: orderedModules }),
      prisma.user.findUnique({ where: { id: userId } })
    ]);

    if (!content) {
      return res.status(404).json({ message: "Content not found" });
    }

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const record = await findOrCreateProgress(userId, contentId);

    if (content.learningMode === "course" && content.modules.length > 0) {
      const completedModuleIds = getCompletedModuleIds(record);
      const readAllModules = content.modules.every((module) =>
        completedModuleIds.includes(module.id)
      );

      if (!readAllModules) {
        return res.status(400).json({
          message: "Read all course modules before marking this course as complete",
          progress: serializeProgress(withSnapshot(record, content))
        });
      }
    } else if (record.engagementSeconds < getSessionRequirementSeconds(content)) {
      return res.status(400).json({
        message: "Spend more time with this learning material before marking it complete",
        progress: serializeProgress(withSnapshot(record, content))
      });
    }

    if (record.completed) {
      return alreadyCompletedResponse(res, { userId, contentId, record, content });
    }

    const completedAt = new Date();

    // The guarded update makes completion happen exactly once, even when two
    // requests arrive together, so credits cannot be awarded twice.
    const outcome = await prisma.$transaction(async (tx) => {
      const { count } = await tx.progress.updateMany({
        where: { id: record.id, completed: false },
        data: { completed: true, completedAt, percentComplete: 100 }
      });

      if (count === 0) {
        return { alreadyCompleted: true };
      }

      let awardedCredits = 0;
      let totalCredits = user.totalCredits;

      if (content.credits > 0) {
        const updatedUser = await tx.user.update({
          where: { id: userId },
          data: { totalCredits: { increment: content.credits } }
        });
        awardedCredits = content.credits;
        totalCredits = updatedUser.totalCredits;
      }

      let certificate = await tx.certificate.findFirst({ where: { userId, contentId } });
      let certificateCreated = false;

      if (!certificate) {
        certificate = await tx.certificate.create({
          data: {
            userId,
            contentId,
            certificateId: crypto.randomBytes(6).toString("hex"),
            issuedAt: completedAt
          }
        });
        certificateCreated = true;
      }

      return { awardedCredits, totalCredits, certificate, certificateCreated };
    });

    if (outcome.alreadyCompleted) {
      const latest = await prisma.progress.findUnique({
        where: { id: record.id },
        include: progressInclude
      });
      return alreadyCompletedResponse(res, { userId, contentId, record: latest, content });
    }

    if (outcome.certificateCreated) {
      await generateCertificate({
        name: user.name,
        title: content.title,
        certificateId: outcome.certificate.certificateId
      });
    }

    const updated = await prisma.progress.findUnique({
      where: { id: record.id },
      include: progressInclude
    });

    return res.json({
      message: "Marked complete, credits awarded, certificate generated",
      progress: serializeProgress(updated),
      awardedCredits: outcome.awardedCredits,
      totalCredits: outcome.totalCredits,
      certificateId: outcome.certificate.certificateId
    });
  } catch (error) {
    console.error("Progress error:", error);
    return res.status(500).json({ message: "Server error" });
  }
};

export const getMyProgress = async (req, res) => {
  try {
    if (req.user?.role === "admin") {
      return res.json([]);
    }

    const progress = await prisma.progress.findMany({
      where: { userId: req.user.id },
      include: {
        ...progressInclude,
        content: {
          select: {
            id: true,
            title: true,
            discipline: true,
            topic: true,
            speaker: true,
            contentType: true,
            credits: true,
            eventDate: true,
            learningMode: true,
            ...orderedModules
          }
        }
      },
      orderBy: { updatedAt: "desc" }
    });

    return res.json(progress.map(serializeProgress));
  } catch (error) {
    console.error("Get progress error:", error);
    return res.status(500).json({ message: "Server error" });
  }
};
