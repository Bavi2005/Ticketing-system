const express = require("express");
const { rateLimit } = require("express-rate-limit");
const config = require("../config");
const { auth } = require("../middleware/auth");
const controller = require("../controllers/authController");
const router = express.Router();
// Slows password guessing. Counts failed attempts per account, not per IP: behind
// Render's proxies many users share one address and would lock each other out.
const loginLimit = rateLimit({
  windowMs: config.RATE_LIMIT_WINDOW_MS,
  limit: config.AUTH_RATE_LIMIT_MAX,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => String(req.body?.email || "").trim().toLowerCase().slice(0, 254),
  message: { message: "Too many failed sign-in attempts. Please try again later." },
});
router.post("/login", loginLimit, controller.login);
router.get("/me", auth, controller.me);
router.put("/profile", auth, controller.updateProfile);
module.exports = router;
