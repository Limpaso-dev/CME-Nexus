import fs from "fs/promises";
import path from "path";
import { prisma } from "../config/db.js";
import { serializeCertificate } from "../utils/serializers.js";

export const getMyCertificates = async (req, res) => {
  try {
    const certificates = await prisma.certificate.findMany({
      where: { userId: req.user.id },
      include: { content: { select: { id: true, title: true } } },
      orderBy: { createdAt: "desc" }
    });

    return res.json(certificates.map(serializeCertificate));
  } catch (err) {
    console.error("Fetch certificates error:", err);
    return res.status(500).json({ message: "Failed to fetch certificates" });
  }
};

export const downloadCertificate = async (req, res) => {
  try {
    const certificate = await prisma.certificate.findFirst({
      where: {
        certificateId: req.params.id,
        userId: req.user.id
      }
    });

    if (!certificate) {
      return res.status(404).json({ message: "Certificate not found" });
    }

    const filePath = path.join(
      process.cwd(),
      "certificates",
      `${certificate.certificateId}.pdf`
    );

    try {
      await fs.access(filePath);
    } catch {
      return res.status(404).json({ message: "File not found" });
    }

    return res.download(filePath);
  } catch (err) {
    console.error("Download certificate error:", err);
    return res.status(500).json({ message: "Failed to download certificate" });
  }
};

/** Public endpoint behind the QR code on each certificate. */
export const verifyCertificate = async (req, res) => {
  try {
    const certificate = await prisma.certificate.findUnique({
      where: { certificateId: req.params.id },
      include: {
        user: { select: { name: true } },
        content: { select: { title: true } }
      }
    });

    if (!certificate) {
      return res.status(404).json({ valid: false });
    }

    return res.json({
      valid: true,
      user: certificate.user?.name,
      content: certificate.content?.title,
      issuedAt: certificate.issuedAt
    });
  } catch (err) {
    console.error("Verify certificate error:", err);
    return res.status(500).json({ valid: false });
  }
};
