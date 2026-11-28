import { prisma } from "../config/db.js";
import { serializeContent, serializeProgress, serializeUser } from "../utils/serializers.js";

export const getDashboard = async (req, res) => {
  try {
    const userId = req.user.id;

    const [completedSessions, certificates, recentProgress, user] = await Promise.all([
      prisma.progress.count({ where: { userId, completed: true } }),
      prisma.certificate.count({ where: { userId } }),
      prisma.progress.findMany({
        where: { userId },
        include: {
          moduleProgress: true,
          content: {
            select: {
              id: true,
              title: true,
              discipline: true,
              contentType: true,
              credits: true,
              eventDate: true
            }
          }
        },
        orderBy: { updatedAt: "desc" },
        take: 5
      }),
      prisma.user.findUnique({ where: { id: userId } })
    ]);

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    return res.json({
      user: serializeUser(user),
      totalCredits: user.totalCredits,
      completedSessions,
      certificates,
      recentProgress: recentProgress.map(serializeProgress)
    });
  } catch (error) {
    console.error("Dashboard error:", error);
    return res.status(500).json({ message: "Failed to load dashboard" });
  }
};

export const getAdminDashboard = async (req, res) => {
  try {
    const [
      totalUsers,
      totalContent,
      completedSessions,
      totalCertificates,
      recentUsers,
      recentContent,
      totalAdmins,
      totalCourses,
      totalLiveEvents,
      contentByType,
      contentByDiscipline
    ] = await Promise.all([
      prisma.user.count(),
      prisma.content.count(),
      prisma.progress.count({ where: { completed: true } }),
      prisma.certificate.count(),
      prisma.user.findMany({ orderBy: { createdAt: "desc" }, take: 5 }),
      prisma.content.findMany({
        orderBy: { createdAt: "desc" },
        take: 5,
        include: {
          createdBy: { select: { id: true, name: true, email: true } },
          modules: { orderBy: { position: "asc" } }
        }
      }),
      prisma.user.count({ where: { role: "admin" } }),
      prisma.content.count({ where: { learningMode: "course" } }),
      prisma.content.count({ where: { isLiveEvent: true } }),
      prisma.content.groupBy({
        by: ["contentType"],
        _count: { _all: true },
        orderBy: { _count: { contentType: "desc" } }
      }),
      prisma.content.groupBy({
        by: ["discipline"],
        where: { discipline: { not: null }, NOT: { discipline: "" } },
        _count: { _all: true },
        orderBy: { _count: { discipline: "desc" } },
        take: 6
      })
    ]);

    return res.json({
      totalUsers,
      totalLearners: totalUsers - totalAdmins,
      totalAdmins,
      totalContent,
      totalCourses,
      totalSessions: totalContent - totalCourses,
      totalLiveEvents,
      completedSessions,
      totalCertificates,
      recentUsers: recentUsers.map(serializeUser),
      recentContent: recentContent.map(serializeContent),
      contentByType: contentByType.map((row) => ({
        _id: row.contentType,
        count: row._count._all
      })),
      contentByDiscipline: contentByDiscipline.map((row) => ({
        _id: row.discipline,
        count: row._count._all
      }))
    });
  } catch (error) {
    console.error("Admin dashboard error:", error);
    return res.status(500).json({ message: "Failed to load admin dashboard" });
  }
};
