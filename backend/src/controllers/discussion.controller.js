import { prisma } from "../config/db.js";
import { isValidId } from "../utils/ids.js";
import { serializeDiscussion } from "../utils/serializers.js";

const authorSelect = { select: { id: true, name: true, role: true } };

const buildDiscussionTree = (posts) => {
  const nodes = posts.map((post) => ({
    ...serializeDiscussion(post),
    replies: []
  }));

  const byId = new Map(nodes.map((node) => [String(node._id), node]));
  const roots = [];

  for (const node of nodes) {
    if (node.parentId) {
      const parent = byId.get(String(node.parentId));
      if (parent) {
        parent.replies.push(node);
        continue;
      }
    }

    roots.push(node);
  }

  const sortReplies = (items) => {
    items.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    items.forEach((item) => sortReplies(item.replies));
  };

  sortReplies(roots);
  return roots.reverse();
};

export const createDiscussion = async (req, res) => {
  try {
    if (req.user?.role === "admin") {
      return res.status(403).json({
        message: "Admins can review discussions, but posting is disabled for admin accounts"
      });
    }

    const { contentId, message, parentId } = req.body;

    if (!isValidId(contentId)) {
      return res.status(400).json({ message: "Invalid content id" });
    }

    if (typeof message !== "string" || !message.trim()) {
      return res.status(400).json({ message: "message is required" });
    }

    const content = await prisma.content.findUnique({
      where: { id: contentId },
      select: { id: true }
    });
    if (!content) {
      return res.status(404).json({ message: "Content not found" });
    }

    let normalizedParentId = null;
    if (parentId != null && parentId !== "") {
      if (!isValidId(parentId)) {
        return res.status(400).json({ message: "Invalid parent discussion id" });
      }

      const parentPost = await prisma.discussion.findFirst({
        where: { id: parentId, contentId },
        select: { id: true }
      });

      if (!parentPost) {
        return res.status(404).json({ message: "Parent discussion not found" });
      }

      normalizedParentId = parentPost.id;
    }

    const post = await prisma.discussion.create({
      data: {
        contentId,
        parentId: normalizedParentId,
        message: message.trim(),
        userId: req.user.id
      },
      include: { user: authorSelect }
    });

    return res.status(201).json(serializeDiscussion(post));
  } catch (error) {
    console.error("Create discussion error:", error);
    return res.status(500).json({ message: "Failed to create discussion" });
  }
};

export const getDiscussions = async (req, res) => {
  try {
    if (!isValidId(req.params.contentId)) {
      return res.status(400).json({ message: "Invalid content id" });
    }

    const posts = await prisma.discussion.findMany({
      where: { contentId: req.params.contentId },
      include: { user: authorSelect },
      orderBy: { createdAt: "asc" }
    });

    return res.json(buildDiscussionTree(posts));
  } catch (error) {
    console.error("Get discussions error:", error);
    return res.status(500).json({ message: "Failed to fetch discussions" });
  }
};
