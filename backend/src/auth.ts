import jwt, { JwtPayload } from "jsonwebtoken";
import crypto from "node:crypto";
import {
  Request,
  Response,
  NextFunction,
  RequestHandler
} from "express";
import { pool } from "./db.js";

export type AdminRole = "super_admin" | "admin";

interface AuthPayload extends JwtPayload {
  role: "student" | "admin";
  studentId?: string;
  sessionId?: string;
  adminId?: string;
  email?: string;
  adminRole?: AdminRole;
}

export interface AuthRequest extends Request {
  auth: AuthPayload;
}

declare global {
  namespace Express {
    interface Request {
      auth: AuthPayload;
    }
  }
}

function jwtSecret(): string {
  const secret = process.env.JWT_SECRET || process.env.JWT_ACCESS_SECRET;
  if (!secret) throw new Error("JWT_SECRET (or JWT_ACCESS_SECRET) must be configured.");
  return secret;
}

function sign(payload: AuthPayload, expiresIn: string | number): string {
  return jwt.sign(payload, jwtSecret(), { expiresIn: expiresIn as any });
}

export function signStudent(studentId: string): string {
  return sign({ role: "student", studentId }, "12h");
}

export function signSession(sessionId: string, studentId: string): string {
  return sign({ role: "student", sessionId, studentId }, "12h");
}

// Administrator privileges are always loaded from PostgreSQL by requireAdmin;
// the JWT deliberately does not carry an authoritative role.
export function signAdmin(adminId: string, email: string): string {
  return sign({ role: "admin", adminId, email }, "12h");
}

export function hashOtp(otp: string): string {
  return crypto.createHash("sha256").update(otp).digest("hex");
}

function readToken(req: Request): AuthPayload | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) return null;
  try {
    return jwt.verify(header.slice(7), jwtSecret()) as AuthPayload;
  } catch {
    return null;
  }
}

export const requireStudent: RequestHandler = (req, res, next) => {
  const payload = readToken(req);
  if (!payload || payload.role !== "student" || !payload.studentId || payload.sessionId) {
    return res.status(401).json({ error: "Student authentication required." });
  }
  (req as AuthRequest).auth = payload;
  next();
};

export const requireStudentSession: RequestHandler = async (req, res, next) => {
  const payload = readToken(req);
  if (!payload || payload.role !== "student" || !payload.studentId || !payload.sessionId) {
    return res.status(401).json({ error: "Active examination session authentication required." });
  }

  try {
    const result = await pool.query(
      `SELECT id,student_id,status,deadline_at
       FROM exam_sessions
       WHERE id=$1 AND student_id=$2
       LIMIT 1`,
      [payload.sessionId, payload.studentId]
    );

    if (!result.rowCount || result.rows[0].status !== "active") {
      return res.status(403).json({ error: "Examination session is not active." });
    }
    if (new Date(result.rows[0].deadline_at).getTime() <= Date.now()) {
      return res.status(403).json({ error: "Examination session has expired." });
    }

    (req as AuthRequest).auth = payload;
    next();
  } catch (error) {
    next(error);
  }
};

export const requireAdmin: RequestHandler = async (req, res, next) => {
  const payload = readToken(req);
  if (!payload || payload.role !== "admin" || !payload.adminId) {
    return res.status(401).json({ error: "Administrator authentication required." });
  }

  try {
    const result = await pool.query(
      `SELECT id,email,role,is_active
       FROM admins
       WHERE id=$1
       LIMIT 1`,
      [payload.adminId]
    );

    if (!result.rowCount || result.rows[0].is_active !== true) {
      return res.status(401).json({ error: "Administrator account is inactive or no longer exists." });
    }

    const role = result.rows[0].role;
    if (role !== "admin" && role !== "super_admin") {
      return res.status(403).json({ error: "Administrator role is not valid." });
    }

    (req as AuthRequest).auth = {
      ...payload,
      email: result.rows[0].email,
      adminRole: role as AdminRole
    };
    next();
  } catch (error) {
    next(error);
  }
};

export const requireSuperAdmin: RequestHandler = (req, res, next) => {
  if ((req as AuthRequest).auth?.adminRole !== "super_admin") {
    return res.status(403).json({ error: "Super Administrator privileges are required." });
  }
  next();
};
