import express from "express";
import {
  downloadCertificate,
  getMyCertificates,
  verifyCertificate
} from "../controllers/certificate.controller.js";
import { protect } from "../middleware/auth.middleware.js";

const router = express.Router();

router.get("/mine", protect, getMyCertificates);
router.get("/download/:id", protect, downloadCertificate);
router.get("/verify/:id", verifyCertificate);

export default router;
