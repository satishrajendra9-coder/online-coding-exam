
import jwt, { JwtPayload } from "jsonwebtoken";
import crypto from "node:crypto";
import {
  Request,
  Response,
  NextFunction,
  RequestHandler
} from "express";

interface AuthPayload extends JwtPayload {
  role: "student" | "admin";
  studentId?: string;
  sessionId?: string;
  adminId?: string;
  email?: string;
}

// Extend Express Request globally.
declare global {
  namespace Express {
    interface Request {
      auth: AuthPayload;
    }
  }
}

export interface AuthRequest extends Request {}

const secret = () => {
  const value = process.env.JWT_SECRET;

  if (!value && process.env.NODE_ENV === "production") {
    throw new Error("JWT_SECRET is required in production.");
  }

  return value || "development-only-change-me";
};

export function signStudent(studentId: string) {
  return jwt.sign(
    { studentId, role: "student" },
    secret(),
    { expiresIn: "12h" }
  );
}

export function signSession(
  sessionId: string,
  studentId: string
) {
  return jwt.sign(
    { sessionId, studentId, role: "student" },
    secret(),
    { expiresIn: "12h" }
  );
}

export function signAdmin(adminId: string, email: string) {
  return jwt.sign(
    { adminId, email, role: "admin" },
    secret(),
    { expiresIn: "12h" }
  );
}

export function hashOtp(otp: string) {
  return crypto
    .createHmac(
      "sha256",
      process.env.OTP_PEPPER || "dev-pepper"
    )
    .update(otp)
    .digest("hex");
}

function readToken(req: Request): AuthPayload {
  const header = req.headers.authorization || "";

  const token = header.startsWith("Bearer ")
    ? header.slice(7)
    : "";

  if (!token) {
    throw new Error("Authentication token missing.");
  }

  const decoded = jwt.verify(token, secret());

  if (typeof decoded === "string") {
    throw new Error("Invalid authentication token.");
  }

  return decoded as AuthPayload;
}

export const requireStudent: RequestHandler = (
  req,
  res,
  next
) => {
  try {
    const auth = readToken(req);

    if (auth.role !== "student" || !auth.studentId) {
      throw new Error("Wrong student token.");
    }

    req.auth = auth;
    next();
  } catch {
    res.status(401).json({
      error: "Student authentication required."
    });
  }
};

export const requireStudentSession: RequestHandler = (
  req,
  res,
  next
) => {
  try {
    const auth = readToken(req);

    if (
      auth.role !== "student" ||
      !auth.studentId ||
      !auth.sessionId
    ) {
      throw new Error("Examination session token required.");
    }

    req.auth = auth;
    next();
  } catch {
    res.status(401).json({
      error: "Active examination session authentication required."
    });
  }
};

export const requireAdmin: RequestHandler = (
  req,
  res,
  next
) => {
  try {
    const auth = readToken(req);

    if (auth.role !== "admin" || !auth.adminId) {
      throw new Error("Wrong administrator token.");
    }

    req.auth = auth;
    next();
  } catch {
    res.status(401).json({
      error: "Administrator authentication required."
    });
  }
};
