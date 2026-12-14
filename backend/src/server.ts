
import express from "express";
import cors from "cors";
import * as helmetModule from "helmet";
import dotenv from "dotenv";
import nodemailer from "nodemailer";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { pool } from "./db.js";
import {
  hashOtp,
  signStudent,
  signSession,
  signAdmin,
  requireStudent,
  requireStudentSession,
  requireAdmin,
  requireSuperAdmin,
  AuthRequest
} from "./auth.js";
import { execute } from "./judge0.js";

dotenv.config();

const app = express();

const helmet = (helmetModule as any).default ?? helmetModule;
app.use(helmet());
app.use(cors({
  origin: process.env.FRONTEND_ORIGIN || "http://localhost:5173"
}));
app.use(express.json({ limit: "2mb" }));

const mailer = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT || 587),
  secure: process.env.SMTP_SECURE === "true",
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS
  }
});

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});


// ==================================================
// STUDENT OTP LOGIN
// ==================================================

app.post("/api/auth/request-otp", async (req, res) => {
  const parsed = z.object({
    studentName: z.string().trim().min(1).max(150),
    course: z.enum(["BCA", "MCA", "BTECH CSE", "BTECH AIML", "POLY CS"]),
    passingYear: z.coerce.number().int().min(2027).max(2040),
    section: z.enum(["A", "B", "C", "None"]),
    rollNumber: z.string().trim().min(1).max(80),
    email: z.string().trim().email().max(254)
  }).safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({
      error: "Enter valid name, course, passing year, section, roll number and email."
    });
  }

  const { studentName, course, passingYear, section } = parsed.data;
  const rollNumber = parsed.data.rollNumber;
  const email = parsed.data.email.toLowerCase();

  const student = await pool.query(
    "SELECT id, roll_number, registered_email FROM students WHERE upper(btrim(roll_number))=upper($1) LIMIT 1",
    [rollNumber]
  );

  if (!student.rowCount) {
    return res.status(404).json({
      error: "Roll number not found."
    });
  }

  const registeredEmail = String(student.rows[0].registered_email || "").toLowerCase();
  if (!registeredEmail) {
    return res.status(403).json({
      error: "Please register your roll number and email before logging in."
    });
  }
  if (registeredEmail !== email) {
    return res.status(403).json({
      error: "This email does not match the email registered with this roll number."
    });
  }

  const otp = String(
    crypto.randomInt(0, 1000000)
  ).padStart(6, "0");

  // A resend replaces any earlier unused login OTP for this account.
  await pool.query(
    `UPDATE otp_challenges SET consumed_at=now()
     WHERE upper(btrim(roll_number))=upper($1)
       AND lower(email)=$2 AND purpose='login' AND consumed_at IS NULL`,
    [String(student.rows[0].roll_number), email]
  );

  await pool.query(
    `INSERT INTO otp_challenges
     (roll_number,email,otp_hash,expires_at,student_name,course,passing_year,section,purpose)
     VALUES($1,$2,$3,now()+interval '5 minutes',$4,$5,$6,$7,'login')`,
    [String(student.rows[0].roll_number), email, hashOtp(otp), studentName, course, passingYear, section]
  );

  await mailer.sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject: "Your examination OTP",
    text: `Your examination OTP is ${otp}. It expires in 5 minutes. Do not share it.`
  });

  return res.json({
    message: "OTP sent. Check your email."
  });
});


// ==================================================
// STUDENT REGISTRATION — ROLL NUMBER + EMAIL + OTP
// ==================================================

app.post("/api/auth/register/request-otp", async (req, res) => {
  const parsed = z.object({
    studentName: z.string().trim().min(1).max(150),
    rollNumber: z.string().trim().min(1).max(80),
    email: z.string().trim().email().max(254)
  }).safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ error: "Enter your full name, roll number and a valid email address." });
  }

  const studentName = parsed.data.studentName;
  const rollNumber = parsed.data.rollNumber;
  const email = parsed.data.email.toLowerCase();

  try {
    // Registration creates a new student. Existing roll numbers must not register again.
    const existingStudent = await pool.query(
      "SELECT id FROM students WHERE upper(btrim(roll_number))=upper($1) LIMIT 1",
      [rollNumber]
    );
    if (existingStudent.rowCount) {
      return res.status(409).json({ error: "This student is already registered. Please log in." });
    }

    const duplicateEmail = await pool.query(
      "SELECT roll_number FROM students WHERE lower(registered_email)=lower($1) LIMIT 1",
      [email]
    );
    if (duplicateEmail.rowCount) {
      return res.status(409).json({ error: "This email address is already registered with another roll number." });
    }

    const otp = String(crypto.randomInt(0, 1000000)).padStart(6, "0");

    // A resend replaces any earlier unused registration OTP for these details.
    await pool.query(
      `UPDATE otp_challenges SET consumed_at=now()
       WHERE upper(btrim(roll_number))=upper($1)
         AND lower(email)=$2 AND purpose='registration' AND consumed_at IS NULL`,
      [rollNumber, email]
    );

    await pool.query(
      `INSERT INTO otp_challenges (roll_number,email,otp_hash,expires_at,student_name,purpose)
       VALUES($1,$2,$3,now()+interval '5 minutes',$4,'registration')`,
      [rollNumber, email, hashOtp(otp), studentName]
    );

    await mailer.sendMail({
      from: process.env.SMTP_FROM,
      to: email,
      subject: "Verify your examination account registration",
      text: `Your registration OTP is ${otp}. It expires in 5 minutes. Do not share it.`
    });

    return res.json({ message: "Registration OTP sent. Check your email." });
  } catch (error) {
    console.error("Registration OTP request failed:", error);
    return res.status(500).json({ error: "Could not send registration OTP. Check the backend terminal." });
  }
});

app.post("/api/auth/register/verify-otp", async (req, res) => {
  const parsed = z.object({
    studentName: z.string().trim().min(1).max(150),
    rollNumber: z.string().trim().min(1).max(80),
    email: z.string().trim().email().max(254),
    otp: z.string().trim().regex(/^\d{6}$/)
  }).safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ error: "Enter your name, roll number, valid email and six-digit OTP." });
  }

  const studentName = parsed.data.studentName;
  const rollNumber = parsed.data.rollNumber;
  const email = parsed.data.email.toLowerCase();
  const otp = parsed.data.otp;
  const client = await pool.connect();
  let transactionStarted = false;

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    const challengeResult = await client.query(
      `SELECT * FROM otp_challenges
       WHERE upper(btrim(roll_number))=upper($1) AND lower(email)=$2 AND purpose='registration'
         AND consumed_at IS NULL
       ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [rollNumber, email]
    );

    if (!challengeResult.rowCount) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      return res.status(400).json({ error: "Registration OTP not found or already used. Request a new OTP." });
    }

    const challenge = challengeResult.rows[0];
    if (String(challenge.student_name || "").trim() !== studentName) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      return res.status(400).json({ error: "The name does not match the registration details. Request a new OTP." });
    }

    if (new Date(challenge.expires_at).getTime() <= Date.now() || Number(challenge.attempts) >= 5) {
      await client.query("UPDATE otp_challenges SET consumed_at=now() WHERE id=$1", [challenge.id]);
      await client.query("COMMIT");
      transactionStarted = false;
      return res.status(400).json({ error: "Registration OTP expired or attempt limit reached. Request a new OTP." });
    }

    await client.query("UPDATE otp_challenges SET attempts=attempts+1 WHERE id=$1", [challenge.id]);
    if (hashOtp(otp) !== challenge.otp_hash) {
      await client.query("COMMIT");
      transactionStarted = false;
      return res.status(400).json({ error: "Incorrect OTP. Check your email or request a new OTP." });
    }

    // Recheck both unique identifiers after OTP verification to prevent duplicate accounts.
    const existingStudent = await client.query(
      "SELECT id FROM students WHERE upper(btrim(roll_number))=upper($1) LIMIT 1 FOR UPDATE",
      [rollNumber]
    );
    if (existingStudent.rowCount) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      return res.status(409).json({ error: "This student is already registered. Please log in." });
    }

    const duplicateEmail = await client.query(
      "SELECT id FROM students WHERE lower(registered_email)=lower($1) LIMIT 1",
      [email]
    );
    if (duplicateEmail.rowCount) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      return res.status(409).json({ error: "This email address is already registered with another roll number." });
    }

    await client.query(
      "INSERT INTO students (roll_number, full_name, registered_email) VALUES ($1, $2, $3)",
      [rollNumber, studentName, email]
    );
    await client.query("UPDATE otp_challenges SET consumed_at=now() WHERE id=$1", [challenge.id]);
    await client.query("COMMIT");
    transactionStarted = false;

    return res.json({ message: "Registration successful. You can now log in." });
  } catch (error: any) {
    if (transactionStarted) {
      try { await client.query("ROLLBACK"); } catch (rollbackError) {
        console.error("Registration rollback failed:", rollbackError);
      }
    }
    if (error?.code === "23505") {
      return res.status(409).json({ error: "This roll number or email is already registered. Please log in or contact the administrator." });
    }
    console.error("Registration OTP verification failed:", error);
    return res.status(500).json({ error: "Registration failed. Check the backend terminal." });
  } finally {
    client.release();
  }
});

// ==================================================
// VERIFY OTP — LOGIN ONLY, NO EXAM SESSION CREATED
// ==================================================

app.post("/api/auth/verify-otp", async (req, res) => {
  const parsed = z.object({
    rollNumber: z.string().trim().min(1).max(80),
    email: z.string().trim().email().max(254),
    otp: z.string().trim().regex(/^\d{6}$/)
  }).safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({
      error: "Invalid verification details. Check roll number, email and six-digit OTP."
    });
  }

  const rollNumber = parsed.data.rollNumber;
  const email = parsed.data.email.toLowerCase();
  const otp = parsed.data.otp;

  const client = await pool.connect();
  let transactionStarted = false;

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    const challengeResult = await client.query(
      `SELECT *
       FROM otp_challenges
       WHERE upper(btrim(roll_number))=upper($1)
         AND lower(email)=$2
         AND purpose='login'
         AND consumed_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [rollNumber, email]
    );

    if (!challengeResult.rowCount) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return res.status(400).json({
        error: "OTP not found or already used. Request a new OTP."
      });
    }

    const challenge = challengeResult.rows[0];

    // Revalidate the roll number + registered email at OTP verification time.
    // This prevents an OTP issued earlier from authenticating an email that is
    // no longer registered against the supplied roll number.
    const registeredStudentResult = await client.query(
      `SELECT id, roll_number, full_name
       FROM students
       WHERE upper(btrim(roll_number))=upper($1)
         AND lower(btrim(registered_email))=lower($2)
       LIMIT 1
       FOR UPDATE`,
      [rollNumber, email]
    );

    if (!registeredStudentResult.rowCount) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      return res.status(403).json({
        error: "The roll number and email do not match a registered student account. Please register first or use your registered email."
      });
    }

    if (
      new Date(challenge.expires_at).getTime() <= Date.now() ||
      Number(challenge.attempts) >= 5
    ) {
      await client.query(
        "UPDATE otp_challenges SET consumed_at=now() WHERE id=$1",
        [challenge.id]
      );

      await client.query("COMMIT");
      transactionStarted = false;

      return res.status(400).json({
        error: "OTP expired or attempt limit reached. Request a new OTP."
      });
    }

    await client.query(
      "UPDATE otp_challenges SET attempts=attempts+1 WHERE id=$1",
      [challenge.id]
    );

    if (hashOtp(otp) !== challenge.otp_hash) {
      await client.query("COMMIT");
      transactionStarted = false;

      return res.status(400).json({
        error: "Incorrect OTP. Check the latest email or request a new OTP."
      });
    }

    const student = registeredStudentResult.rows[0];

    await client.query(
      "UPDATE otp_challenges SET consumed_at=now() WHERE id=$1",
      [challenge.id]
    );

    await client.query("COMMIT");
    transactionStarted = false;

    return res.json({
      token: signStudent(student.id),
      student: {
        id: student.id,
        rollNumber: student.roll_number,
        name: student.full_name
      }
    });

  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("OTP rollback failed:", rollbackError);
      }
    }

    console.error("OTP verification failed:", error);

    return res.status(500).json({
      error: "Login failed. Check the backend terminal."
    });

  } finally {
    client.release();
  }
});


// ==================================================
// STUDENT DASHBOARD
// ==================================================

app.get(
  "/api/student/dashboard",
  requireStudent,
  async (req: AuthRequest, res) => {
    const studentId = req.auth.studentId;
    if (!studentId) {
  return res.status(401).json({
    error: "Student authentication required."
  });
}

    const studentResult = await pool.query(
      `SELECT id,roll_number,full_name
       FROM students
       WHERE id=$1`,
      [studentId]
    );

    if (!studentResult.rowCount) {
      return res.status(404).json({
        error: "Student account not found."
      });
    }

    const examsResult = await pool.query(
      `SELECT
         e.id,
         e.title,
         e.duration_seconds,
         e.max_violations,
         e.capture_interval_seconds,
         e.starts_at,
         e.ends_at,
         e.created_at,
         e.publish_version,
         s.id AS session_id,
         s.started_at,
         s.deadline_at,
         s.submitted_at,
         s.submission_reason,
         s.status AS session_status,
         COALESCE(v.violation_count,0) AS violation_count,
         COALESCE(result.total_marks,0) AS total_marks,
         COALESCE(result.marks_obtained,0) AS marks_obtained,
         COALESCE(result.passed_count,0) AS passed_count,
         COALESCE(result.failed_count,0) AS failed_count
       FROM exams e

       LEFT JOIN LATERAL (
         SELECT *
         FROM exam_sessions es
         WHERE es.exam_id=e.id
           AND es.student_id=$1
           AND es.publish_version=e.publish_version
         ORDER BY es.started_at DESC
         LIMIT 1
       ) s ON TRUE

       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS violation_count
         FROM violations vv
         WHERE vv.session_id=s.id
       ) v ON TRUE

       LEFT JOIN LATERAL (
         SELECT
           COALESCE(SUM(sb.total_marks),0) AS total_marks,
           COALESCE(SUM(sb.marks_obtained),0) AS marks_obtained,
           COALESCE(SUM(sb.passed_count),0) AS passed_count,
           COALESCE(SUM(sb.failed_count),0) AS failed_count
         FROM submissions sb
         WHERE sb.session_id=s.id
       ) result ON TRUE

       WHERE e.is_published=TRUE
       ORDER BY
         CASE
           WHEN s.status='active' THEN 0
           WHEN e.starts_at IS NOT NULL AND e.starts_at>now() THEN 1
           WHEN s.status IN ('submitted','evaluated') THEN 2
           ELSE 3
         END,
         e.created_at DESC`,
      [studentId]
    );

    const exams = examsResult.rows.map((exam: any) => {
      let status = "Active";

      if (
        exam.session_status === "submitted" ||
        exam.session_status === "evaluated"
      ) {
        status = "Completed";
      } else if (
        exam.session_status === "active" &&
        exam.ends_at &&
        new Date(exam.ends_at).getTime() <= Date.now()
      ) {
        status = "Expired";
      } else if (
        exam.session_status === "active" &&
        new Date(exam.deadline_at).getTime() > Date.now()
      ) {
        status = "In Progress";
      } else if (
        exam.session_status === "active" &&
        new Date(exam.deadline_at).getTime() <= Date.now()
      ) {
        status = "Expired";
      } else if (
        exam.starts_at &&
        new Date(exam.starts_at).getTime() > Date.now()
      ) {
        status = "Upcoming";
      } else if (
        exam.ends_at &&
        new Date(exam.ends_at).getTime() < Date.now()
      ) {
        status = "Closed";
      }

      return {
        id: exam.id,
        title: exam.title,
        durationSeconds: Number(exam.duration_seconds),
        maxViolations: Number(exam.max_violations),
        captureIntervalSeconds: Number(exam.capture_interval_seconds),
        startsAt: exam.starts_at,
        endsAt: exam.ends_at,
        status,
        sessionId: exam.session_id,
        createdAt: exam.created_at,
        startedAt: exam.started_at,
        deadlineAt: exam.deadline_at,
        submittedAt: exam.submitted_at,
        submissionReason: exam.submission_reason,
        violationCount: Number(exam.violation_count || 0),
        marksObtained: Number(exam.marks_obtained),
        totalMarks: Number(exam.total_marks),
        passedCount: Number(exam.passed_count),
        failedCount: Number(exam.failed_count)
      };
    });

    const history = exams
      .filter((exam: any) => exam.status === "Completed")
      .map((exam: any) => ({
        examId: exam.id,
        title: exam.title,
        submittedAt: exam.submittedAt,
        submissionReason: exam.submissionReason,
        marksObtained: exam.marksObtained,
        totalMarks: exam.totalMarks,
        passedCount: exam.passedCount,
        failedCount: exam.failedCount
      }));

    return res.json({
      student: {
        id: studentResult.rows[0].id,
        rollNumber: studentResult.rows[0].roll_number,
        name: studentResult.rows[0].full_name
      },
      exams,
      history
    });
  }
);


// ==================================================
// START OR RESUME AN EXAMINATION
// ==================================================

app.post(
  "/api/student/exams/:examId/start",
  requireStudent,
  async (req: AuthRequest, res) => {
    const examId = req.params.examId;
    const studentId = req.auth.studentId;
    if (!studentId) {
  return res.status(401).json({
    error: "Student authentication required."
  });
}

    if (
      typeof examId !== "string" ||
      !z.string().uuid().safeParse(examId).success
    ) {
      return res.status(400).json({
        error: "Invalid examination ID."
      });
    }

    const client = await pool.connect();
    let transactionStarted = false;

    try {
      await client.query("BEGIN");
      transactionStarted = true;

      const examResult = await client.query(
        `SELECT *
         FROM exams
         WHERE id=$1 AND is_published=TRUE
         FOR UPDATE`,
        [examId]
      );

      if (!examResult.rowCount) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return res.status(404).json({
          error: "Published examination not found."
        });
      }

      const exam = examResult.rows[0];

      if (
        exam.starts_at &&
        new Date(exam.starts_at).getTime() > Date.now()
      ) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return res.status(403).json({
          error: "This examination has not started yet.",
          startsAt: exam.starts_at
        });
      }

      if (
        exam.ends_at &&
        new Date(exam.ends_at).getTime() < Date.now()
      ) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return res.status(403).json({
          error: "The examination schedule has ended."
        });
      }

      const existingResult = await client.query(
        `SELECT *
         FROM exam_sessions
         WHERE exam_id=$1
           AND student_id=$2
           AND publish_version=$3
         ORDER BY started_at DESC
         LIMIT 1
         FOR UPDATE`,
        [examId, studentId, Number(exam.publish_version || 1)]
      );

      let session = existingResult.rows[0];

      if (session) {
        if (session.status !== "active") {
          await client.query("ROLLBACK");
          transactionStarted = false;

          return res.status(409).json({
            error: "This examination has already been submitted or closed.",
            status: session.status
          });
        }

        if (new Date(session.deadline_at).getTime() <= Date.now()) {
          await client.query(
            `UPDATE exam_sessions
             SET status='submitted',
                 submitted_at=COALESCE(submitted_at,now()),
                 submission_reason=COALESCE(submission_reason,'time_expired')
             WHERE id=$1 AND status='active'`,
            [session.id]
          );

          await client.query("COMMIT");
          transactionStarted = false;

          return res.status(409).json({
            error: "The examination time has expired. The session cannot be resumed."
          });
        }

      } else {
        const created = await client.query(
          `INSERT INTO exam_sessions
           (
             exam_id,
             student_id,
             entered_email,
             login_name,
             login_course,
             login_passing_year,
             login_section,
             publish_version,
             started_at,
             deadline_at
           )
           SELECT
             $1,
             $2,
             lower(o.email),
             o.student_name,
             o.course,
             o.passing_year,
             o.section,
             $3,
             now(),
             CASE WHEN $5::timestamptz IS NULL THEN now()+($4::integer * interval '1 second') ELSE LEAST(now()+($4::integer * interval '1 second'), $5::timestamptz) END
           FROM otp_challenges o
           WHERE o.roll_number=(
             SELECT roll_number FROM students WHERE id=$2
           )
           AND o.consumed_at IS NOT NULL
           ORDER BY o.created_at DESC
           LIMIT 1
           RETURNING *`,
          [
            examId,
            studentId,
            Number(exam.publish_version || 1),
            Number(exam.duration_seconds),
            exam.ends_at
          ]
        );

        if (!created.rowCount) {
          await client.query("ROLLBACK");
          transactionStarted = false;

          return res.status(400).json({
            error: "Could not determine the verified email address. Please log in again."
          });
        }

        session = created.rows[0];
      }

      await client.query("COMMIT");
      transactionStarted = false;

      return res.json({
        token: signSession(session.id, studentId),
        sessionId: session.id,
        examId: exam.id,
        examTitle: exam.title,
        deadlineAt: session.deadline_at,
        captureIntervalSeconds: Number(exam.capture_interval_seconds || 30),
        status: session.status,
        resumed: Boolean(existingResult.rowCount)
      });

    } catch (error) {
      if (transactionStarted) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("Start exam rollback failed:", rollbackError);
        }
      }

      console.error("Start exam failed:", error);

      return res.status(500).json({
        error: "Could not start the examination. Check the backend terminal."
      });

    } finally {
      client.release();
    }
  }
);


// ==================================================
// STUDENT QUESTIONS
// ==================================================

app.get(
  "/api/exam/:examId/questions",
  requireStudentSession,
  async (req: AuthRequest, res) => {
    const examId = req.params.examId;

    const session = await pool.query(
      `SELECT *
       FROM exam_sessions
       WHERE id=$1 AND student_id=$2 AND exam_id=$3`,
      [req.auth.sessionId, req.auth.studentId, examId]
    );

    if (!session.rowCount || session.rows[0].status !== "active") {
      return res.status(403).json({
        error: "Exam session is not active or does not belong to this examination."
      });
    }

    if (new Date(session.rows[0].deadline_at).getTime() <= Date.now()) {
      return res.status(409).json({
        error: "Exam deadline has passed."
      });
    }

    const questions = await pool.query(
      `SELECT
         q.id,
         q.title,
         q.problem_statement,
         q.input_description,
         q.output_description,
         q.question_order,
         q.marks,
         q.time_limit_seconds,
         q.allowed_languages,
         COALESCE(
           json_agg(
             json_build_object(
               'id',tc.id,
               'input',tc.input_data,
               'expectedOutput',tc.expected_output,
               'marks',tc.marks,
               'order',tc.test_order
             )
           ) FILTER (
             WHERE tc.id IS NOT NULL AND tc.is_hidden=FALSE
           ),
           '[]'
         ) AS sample_cases
       FROM questions q
       LEFT JOIN test_cases tc ON tc.question_id=q.id
       WHERE q.exam_id=$1
       GROUP BY q.id
       ORDER BY q.question_order`,
      [examId]
    );

    return res.json({
      questions: questions.rows,
      deadlineAt: session.rows[0].deadline_at
    });
  }
);


// ==================================================
// STUDENT DRAFT
// ==================================================

app.put(
  "/api/submissions/draft",
  requireStudentSession,
  async (req: AuthRequest, res) => {
    const parsed = z.object({
      questionId: z.string().uuid(),
      language: z.enum([
        "c", "cpp", "java", "python", "javascript"
      ]),
      sourceCode: z.string().max(200000)
    }).safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({
        error: "Invalid draft."
      });
    }

    const session = await pool.query(
      `SELECT *
       FROM exam_sessions
       WHERE id=$1 AND student_id=$2 AND status='active'`,
      [req.auth.sessionId, req.auth.studentId]
    );

    if (!session.rowCount) {
      return res.status(403).json({
        error: "Session is not active."
      });
    }

    if (new Date(session.rows[0].deadline_at).getTime() <= Date.now()) {
      return res.status(409).json({
        error: "Exam deadline has passed. Submit now."
      });
    }

    const question = await pool.query(
      `SELECT id
       FROM questions
       WHERE id=$1 AND exam_id=$2`,
      [parsed.data.questionId, session.rows[0].exam_id]
    );

    if (!question.rowCount) {
      return res.status(404).json({
        error: "Question does not belong to this examination."
      });
    }

    await pool.query(
      `INSERT INTO submissions
       (session_id,question_id,language,source_code,status)
       VALUES($1,$2,$3,$4,'draft')
       ON CONFLICT(session_id,question_id)
       DO UPDATE SET
         language=EXCLUDED.language,
         source_code=EXCLUDED.source_code
       WHERE submissions.status='draft'`,
      [
        req.auth.sessionId,
        parsed.data.questionId,
        parsed.data.language,
        parsed.data.sourceCode
      ]
    );

    return res.json({ saved: true });
  }
);


// ==================================================
// STUDENT RUN SAMPLE TEST CASES
// ==================================================

app.post(
  "/api/code/run-samples",
  requireStudentSession,
  async (req: AuthRequest, res) => {
    const parsed = z.object({
      language: z.enum([
        "c", "cpp", "java", "python", "javascript"
      ]),
      sourceCode: z.string().max(200000),
      questionId: z.string().uuid()
    }).safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({
        error: "Invalid request."
      });
    }

    const session = await pool.query(
      `SELECT *
       FROM exam_sessions
       WHERE id=$1 AND student_id=$2 AND status='active'`,
      [req.auth.sessionId, req.auth.studentId]
    );

    if (!session.rowCount) {
      return res.status(403).json({
        error: "Session is not active."
      });
    }

    if (new Date(session.rows[0].deadline_at).getTime() <= Date.now()) {
      return res.status(409).json({
        error: "Exam deadline has passed."
      });
    }

    const question = await pool.query(
      `SELECT *
       FROM questions
       WHERE id=$1 AND exam_id=$2`,
      [parsed.data.questionId, session.rows[0].exam_id]
    );

    if (!question.rowCount) {
      return res.status(404).json({
        error: "Question not found in this examination."
      });
    }

    const cases = await pool.query(
      `SELECT *
       FROM test_cases
       WHERE question_id=$1 AND is_hidden=FALSE
       ORDER BY test_order`,
      [parsed.data.questionId]
    );

    const results = [];

    for (const tc of cases.rows) {
      const result = await execute(
        parsed.data.language,
        parsed.data.sourceCode,
        tc.input_data,
        Number(question.rows[0].execution_time_limit_seconds),
        question.rows[0].memory_limit_kb
      );

      // Judge0 status "Accepted" only means the program executed successfully.
      // It does NOT mean that its output matches the expected answer.
      const actualOutput = String(result.stdout ?? "").replace(/\r\n/g, "\n").trimEnd();
      const expectedOutput = String(tc.expected_output ?? "").replace(/\r\n/g, "\n").trimEnd();
      const executionSucceeded = result.status?.id === 3;
      const passed = executionSucceeded && actualOutput === expectedOutput;

      results.push({
        input: tc.input_data,
        expectedOutput: tc.expected_output,
        actualOutput: result.stdout,
        stderr: result.stderr,
        compileOutput: result.compile_output,
        // Show Wrong Answer when execution succeeded but output differs.
        status: executionSucceeded
          ? (passed ? "Accepted" : "Wrong Answer")
          : (result.status?.description || "Execution Failed"),
        passed
      });
    }

    return res.json({ results });
  }
);


// ==================================================
// STUDENT SUBMISSION AND EVALUATION
// ==================================================

app.post(
  "/api/exam/submit",
  requireStudentSession,
  async (req: AuthRequest, res) => {
    const reason = String(req.body.reason || "manual").slice(0, 80);

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const sessionResult = await client.query(
        `SELECT *
         FROM exam_sessions
         WHERE id=$1 AND student_id=$2
         FOR UPDATE`,
        [req.auth.sessionId, req.auth.studentId]
      );

      if (!sessionResult.rowCount) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          error: "Session not found."
        });
      }

      const session = sessionResult.rows[0];

      if (session.status !== "active") {
        await client.query("ROLLBACK");

        return res.json({
          status: session.status,
          message: "Already submitted."
        });
      }

      await client.query(
        `UPDATE exam_sessions
         SET status='submitted',
             submitted_at=now(),
             submission_reason=$2
         WHERE id=$1 AND status='active'`,
        [req.auth.sessionId, reason]
      );

      await client.query("COMMIT");

    } catch (error) {
      await client.query("ROLLBACK");
      client.release();

      console.error("Submission start failed:", error);

      return res.status(500).json({
        error: "Could not submit the examination."
      });
    }

    client.release();

    try {
      const submissions = await pool.query(
        `SELECT *
         FROM submissions
         WHERE session_id=$1
           AND status IN ('draft','pending')`,
        [req.auth.sessionId]
      );

      for (const submission of submissions.rows) {
        const question = await pool.query(
          "SELECT * FROM questions WHERE id=$1",
          [submission.question_id]
        );

        if (!question.rowCount) continue;

        const cases = await pool.query(
          `SELECT *
           FROM test_cases
           WHERE question_id=$1
           ORDER BY test_order`,
          [submission.question_id]
        );

        let marks = 0;
        let passed = 0;
        let failed = 0;
        const details = [];

        for (const tc of cases.rows) {
          try {
            const result = await execute(
              submission.language,
              submission.source_code,
              tc.input_data,
              Number(question.rows[0].execution_time_limit_seconds),
              question.rows[0].memory_limit_kb
            );

            const actual = (result.stdout ?? "")
              .replace(/\r\n/g, "\n")
              .trimEnd();

            const expected = String(tc.expected_output)
              .replace(/\r\n/g, "\n")
              .trimEnd();

            const isPassed =
              result.status?.id === 3 &&
              actual === expected;

            if (isPassed) {
              marks += Number(tc.marks);
              passed++;
            } else {
              failed++;
            }

            details.push({
              testCaseId: tc.id,
              hidden: tc.is_hidden,
              passed: isPassed,
              marksAwarded: isPassed ? Number(tc.marks) : 0,
              status: result.status?.description,
              actualOutput: tc.is_hidden ? undefined : result.stdout,
              expectedOutput: tc.is_hidden ? undefined : tc.expected_output
            });

          } catch {
            failed++;

            details.push({
              testCaseId: tc.id,
              hidden: tc.is_hidden,
              passed: false,
              marksAwarded: 0,
              status: "Evaluation error"
            });
          }
        }

        await pool.query(
          `UPDATE submissions
           SET status='evaluated',
               marks_obtained=$2,
               total_marks=$3,
               passed_count=$4,
               failed_count=$5,
               execution_details=$6
           WHERE id=$1`,
          [
            submission.id,
            marks,
            cases.rows.reduce(
              (sum: number, item: any) => sum + Number(item.marks),
              0
            ),
            passed,
            failed,
            JSON.stringify(details)
          ]
        );
      }

      await pool.query(
        `UPDATE exam_sessions
         SET status='evaluated'
         WHERE id=$1 AND status='submitted'`,
        [req.auth.sessionId]
      );

      return res.json({
        status: "evaluated",
        message: "Examination submitted and evaluated."
      });

    } catch (error) {
      console.error("Examination evaluation failed:", error);

      return res.status(500).json({
        error: "Submission was recorded, but evaluation failed. Contact the administrator."
      });
    }
  }
);


// ==================================================
// VIOLATION TRACKING
// ==================================================

app.post(
  "/api/exam/violation",
  requireStudentSession,
  async (req: AuthRequest, res) => {
    const type = String(req.body.type || "unknown").slice(0, 80);

    const session = await pool.query(
      `SELECT s.id,s.exam_id,s.status,e.max_violations
       FROM exam_sessions s
       JOIN exams e ON e.id=s.exam_id
       WHERE s.id=$1 AND s.student_id=$2`,
      [req.auth.sessionId, req.auth.studentId]
    );

    if (!session.rowCount || session.rows[0].status !== "active") {
      return res.status(403).json({
        error: "Active examination session not found."
      });
    }

    await pool.query(
      `INSERT INTO violations
       (session_id,violation_type,details)
       VALUES($1,$2,$3)`,
      [
        req.auth.sessionId,
        type,
        JSON.stringify({ source: "student_client" })
      ]
    );

    const count = await pool.query(
      `SELECT count(*)::int AS n
       FROM violations
       WHERE session_id=$1`,
      [req.auth.sessionId]
    );

    const shouldSubmit =
      count.rows[0].n >= Number(session.rows[0].max_violations);

    return res.json({
      count: count.rows[0].n,
      maxViolations: Number(session.rows[0].max_violations),
      shouldSubmit
    });
  }
);


// ==================================================
// WEBCAM CAPTURE METADATA
// ==================================================

app.post(
  "/api/exam/capture-metadata",
  requireStudentSession,
  async (req: AuthRequest, res) => {
    const parsed = z.object({
      imageData: z.string().min(100).max(1500000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
      mimeType: z.literal("image/jpeg"),
      width: z.number().int().min(1).max(640),
      height: z.number().int().min(1).max(480)
    }).safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid camera image. Please allow camera access and try again." });
    }

    const session = await pool.query(
      `SELECT s.id,s.status,s.deadline_at,e.capture_interval_seconds,
              (SELECT MAX(captured_at) FROM exam_camera_captures c WHERE c.session_id=s.id) AS last_capture_at
       FROM exam_sessions s
       JOIN exams e ON e.id=s.exam_id
       WHERE s.id=$1 AND s.student_id=$2`,
      [req.auth.sessionId, req.auth.studentId]
    );

    if (
      !session.rowCount ||
      session.rows[0].status !== "active" ||
      new Date(session.rows[0].deadline_at).getTime() <= Date.now()
    ) {
      return res.status(403).json({ error: "Active examination session not found or its deadline has passed." });
    }

    const intervalMs = Math.max(10, Number(session.rows[0].capture_interval_seconds || 30)) * 1000;
    const lastCapture = session.rows[0].last_capture_at
      ? new Date(session.rows[0].last_capture_at).getTime()
      : 0;
    if (lastCapture && Date.now() - lastCapture < intervalMs - 1000) {
      return res.status(429).json({ error: "The next camera snapshot is not due yet." });
    }

    const imageBuffer = Buffer.from(parsed.data.imageData, "base64");
    if (
      imageBuffer.length < 4 ||
      imageBuffer.length > 1100000 ||
      imageBuffer[0] !== 0xff || imageBuffer[1] !== 0xd8 || imageBuffer[2] !== 0xff
    ) {
      return res.status(400).json({ error: "The uploaded image is not a valid JPEG snapshot." });
    }

    await pool.query(
      `INSERT INTO exam_camera_captures
       (session_id,image_data,mime_type,image_width,image_height,byte_size)
       VALUES($1,$2,'image/jpeg',$3,$4,$5)`,
      [req.auth.sessionId, imageBuffer, parsed.data.width, parsed.data.height, imageBuffer.length]
    );

    return res.status(201).json({ accepted: true, stored: true });
  }
);


// ==================================================
// CAMERA-BASED AI PROCTORING EVENTS
// These alerts are stored separately from violation-limit events. A face or
// head-direction alert therefore never auto-submits an examination.
// ==================================================

app.post(
  "/api/exam/proctoring-event",
  requireStudentSession,
  async (req: AuthRequest, res) => {
    const parsed = z.object({
      eventType: z.enum([
        "face_absent_15_seconds",
        "multiple_faces_detected",
        "head_direction_away_10_seconds",
        "camera_obstruction_suspected",
        "face_detection_unavailable"
      ]),
      severity: z.enum(["warning", "review"]),
      details: z.record(z.any()).optional()
    }).safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid camera proctoring event." });
    }

    const details = parsed.data.details || {};
    if (JSON.stringify(details).length > 2000) {
      return res.status(400).json({ error: "Camera event details are too large." });
    }

    // Only sustained face absence, multiple faces and sustained head direction
    // alerts qualify for the repeated-alert policy. Model failures and possible
    // camera obstruction remain review-only because they can be environmental.
    const qualifyingEventTypes = [
      "face_absent_15_seconds",
      "multiple_faces_detected",
      "head_direction_away_10_seconds"
    ];
    const isQualifyingEvent = qualifyingEventTypes.includes(parsed.data.eventType);

    const client = await pool.connect();
    let transactionStarted = false;

    try {
      await client.query("BEGIN");
      transactionStarted = true;

      // Lock the active session so simultaneous camera events are counted in
      // a consistent order and cannot race the first-warning/repeat decision.
      const session = await client.query(
        `SELECT s.id,s.status,s.deadline_at,e.max_violations
         FROM exam_sessions s
         JOIN exams e ON e.id=s.exam_id
         WHERE s.id=$1 AND s.student_id=$2
         FOR UPDATE OF s`,
        [req.auth.sessionId, req.auth.studentId]
      );

      if (!session.rowCount || session.rows[0].status !== "active" ||
          new Date(session.rows[0].deadline_at).getTime() <= Date.now()) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        return res.status(403).json({ error: "Active examination session not found." });
      }

      // Deduplicate identical event types within a short period on the server too.
      const recent = await client.query(
        `SELECT id FROM exam_proctoring_events
         WHERE session_id=$1 AND event_type=$2
           AND created_at > now() - interval '50 seconds'
         LIMIT 1`,
        [req.auth.sessionId, parsed.data.eventType]
      );
      if (recent.rowCount) {
        await client.query("COMMIT");
        transactionStarted = false;
        return res.json({ stored: false, duplicate: true });
      }

      // The first qualifying AI alert is a warning. Each subsequent qualifying
      // alert is also added to the existing violations history.
      let priorQualifyingEvents = 0;
      if (isQualifyingEvent) {
        const prior = await client.query(
          `SELECT COUNT(*)::int AS count
           FROM exam_proctoring_events
           WHERE session_id=$1 AND event_type = ANY($2::text[])`,
          [req.auth.sessionId, qualifyingEventTypes]
        );
        priorQualifyingEvents = Number(prior.rows[0].count || 0);
      }

      await client.query(
        `INSERT INTO exam_proctoring_events(session_id,event_type,severity,details)
         VALUES($1,$2,$3,$4::jsonb)`,
        [req.auth.sessionId, parsed.data.eventType, parsed.data.severity, JSON.stringify(details)]
      );

      const isViolation = isQualifyingEvent && priorQualifyingEvents >= 1;
      let violationCount = null;
      let maxViolations = Number(session.rows[0].max_violations);
      let shouldSubmit = false;

      if (isViolation) {
        await client.query(
          `INSERT INTO violations(session_id,violation_type,details)
           VALUES($1,$2,$3::jsonb)`,
          [
            req.auth.sessionId,
            `video_${parsed.data.eventType}`,
            JSON.stringify({
              source: "camera_ai_proctoring",
              eventType: parsed.data.eventType,
              details
            })
          ]
        );

        const count = await client.query(
          `SELECT COUNT(*)::int AS count
           FROM violations
           WHERE session_id=$1`,
          [req.auth.sessionId]
        );
        violationCount = Number(count.rows[0].count);
        shouldSubmit = violationCount >= maxViolations;
      }

      await client.query("COMMIT");
      transactionStarted = false;

      return res.status(201).json({
        stored: true,
        isQualifyingEvent,
        firstWarning: isQualifyingEvent && !isViolation,
        isViolation,
        warningOnly: !isQualifyingEvent,
        violationCount,
        maxViolations,
        shouldSubmit
      });
    } catch (error) {
      if (transactionStarted) {
        try { await client.query("ROLLBACK"); } catch (rollbackError) {
          console.error("Camera proctoring event rollback failed:", rollbackError);
        }
      }
      console.error("Camera proctoring event failed:", error);
      return res.status(500).json({ error: "Could not record the camera proctoring event." });
    } finally {
      client.release();
    }
  }
);


// ==================================================
// STUDENT RESULTS FOR CURRENT EXAMINATION
// ==================================================

app.get(
  "/api/results/me",
  requireStudentSession,
  async (req: AuthRequest, res) => {
    const session = await pool.query(
      `SELECT id,exam_id,status,submitted_at,submission_reason
       FROM exam_sessions
       WHERE id=$1 AND student_id=$2`,
      [req.auth.sessionId, req.auth.studentId]
    );

    if (!session.rowCount) {
      return res.status(404).json({
        error: "Session not found."
      });
    }

    const results = await pool.query(
      `SELECT
         q.question_order,
         q.title,
         s.language,
         s.status,
         s.marks_obtained,
         s.total_marks,
         s.passed_count,
         s.failed_count
       FROM submissions s
       JOIN questions q ON q.id=s.question_id
       WHERE s.session_id=$1
       ORDER BY q.question_order`,
      [req.auth.sessionId]
    );

    return res.json({
      session: session.rows[0],
      results: results.rows
    });
  }
);


// ==================================================
// STUDENT RESULT LOOKUP AFTER LOGIN
// ==================================================
// Uses the student login token, not the expired examination-session token.
app.get(
  "/api/results/exams/:examId",
  requireStudent,
  async (req: AuthRequest, res) => {
    const examId = req.params.examId;

    if (typeof examId !== "string" || !z.string().uuid().safeParse(examId).success) {
      return res.status(400).json({ error: "Invalid examination ID." });
    }

    try {
      const sessionResult = await pool.query(
        `SELECT id,exam_id,status,submitted_at,submission_reason
         FROM exam_sessions
         WHERE exam_id=$1 AND student_id=$2
         ORDER BY started_at DESC NULLS LAST
         LIMIT 1`,
        [examId, req.auth.studentId]
      );

      if (!sessionResult.rowCount) {
        return res.status(404).json({ error: "No examination attempt was found." });
      }

      const session = sessionResult.rows[0];
      if (session.status !== "evaluated") {
        return res.status(409).json({
          error: session.status === "submitted"
            ? "Your examination was submitted, but evaluation is still pending."
            : "The result is not available for this examination."
        });
      }

      const questionResult = await pool.query(
        `SELECT
           q.id AS question_id,
           q.question_order,
           q.title,
           s.status AS submission_status,
           COALESCE(s.marks_obtained,0) AS marks_obtained,
           COALESCE(s.total_marks,tc_totals.total_marks,0) AS total_marks,
           COALESCE(s.passed_count,0) AS passed_count,
           COALESCE(s.failed_count,0) AS failed_count,
           COALESCE(s.execution_details,'[]'::jsonb) AS execution_details,
           tc_totals.visible_total,
           tc_totals.hidden_total
         FROM questions q
         LEFT JOIN submissions s
           ON s.question_id=q.id AND s.session_id=$2
         LEFT JOIN LATERAL (
           SELECT
             COALESCE(SUM(tc.marks),0) AS total_marks,
             COUNT(*) FILTER (WHERE tc.is_hidden=FALSE)::int AS visible_total,
             COUNT(*) FILTER (WHERE tc.is_hidden=TRUE)::int AS hidden_total
           FROM test_cases tc
           WHERE tc.question_id=q.id
         ) tc_totals ON TRUE
         WHERE q.exam_id=$1
         ORDER BY q.question_order`,
        [examId, session.id]
      );

      const results = questionResult.rows.map((row: any) => {
        let details: any[] = [];
        try {
          details = Array.isArray(row.execution_details)
            ? row.execution_details
            : typeof row.execution_details === "string"
              ? JSON.parse(row.execution_details)
              : [];
        } catch {
          details = [];
        }

        const visibleDetails = details
          .filter((item: any) => !item.hidden)
          .map((item: any) => ({
            testCaseId: item.testCaseId,
            passed: Boolean(item.passed),
            marksAwarded: Number(item.marksAwarded || 0),
            status: String(item.status || "Evaluated"),
            actualOutput: item.actualOutput ?? null,
            expectedOutput: item.expectedOutput ?? null
          }));

        const hiddenDetails = details.filter((item: any) => Boolean(item.hidden));
        const hiddenPassed = hiddenDetails.filter((item: any) => Boolean(item.passed)).length;
        const hiddenFailed = hiddenDetails.length - hiddenPassed;
        const notAttempted = !row.submission_status;

        return {
          questionId: row.question_id,
          questionOrder: Number(row.question_order),
          title: row.title,
          status: notAttempted ? "Not Attempted" : "Evaluated",
          marksAwarded: Number(row.marks_obtained || 0),
          totalMarks: Number(row.total_marks || 0),
          passedCount: Number(row.passed_count || 0),
          failedCount: Number(row.failed_count || 0),
          notAttempted,
          visibleDetails,
          hiddenSummary: {
            total: Number(row.hidden_total || 0),
            passed: hiddenPassed,
            failed: hiddenFailed
          }
        };
      });

      const summary = results.reduce((acc: any, item: any) => {
        acc.marksAwarded += item.marksAwarded;
        acc.totalMarks += item.totalMarks;
        acc.passedCount += item.passedCount;
        acc.failedCount += item.failedCount;
        if (item.notAttempted) acc.notAttemptedCount++;
        return acc;
      }, {
        marksAwarded: 0,
        totalMarks: 0,
        percentage: 0,
        passedCount: 0,
        failedCount: 0,
        notAttemptedCount: 0
      });

      summary.percentage = summary.totalMarks > 0
        ? Number(((summary.marksAwarded / summary.totalMarks) * 100).toFixed(2))
        : 0;

      return res.json({
        session: {
          id: session.id,
          status: session.status,
          submittedAt: session.submitted_at,
          submissionReason: session.submission_reason
        },
        summary,
        results
      });

    } catch (error) {
      console.error("Student result lookup failed:", error);
      return res.status(500).json({ error: "Could not load examination result." });
    }
  }
);


// ==================================================
// ADMIN TESTING MODE
// ==================================================


// --------------------------------------------------
// ADMIN LOGIN
// --------------------------------------------------

app.post("/api/admin/login", async (req, res) => {
  const parsed = z.object({
    email: z.string().trim().email().max(254),
    password: z.string().min(1).max(200)
  }).safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({
      error: "Enter a valid administrator email and password."
    });
  }

  const result = await pool.query(
    `SELECT id,email,password_hash,display_name,role,is_active
     FROM admins
     WHERE lower(email)=lower($1)`,
    [parsed.data.email]
  );

  if (
    !result.rowCount ||
    result.rows[0].is_active !== true ||
    !(await bcrypt.compare(parsed.data.password, result.rows[0].password_hash))
  ) {
    return res.status(401).json({
      error: "Invalid administrator credentials or inactive account."
    });
  }

  const admin = result.rows[0];
  return res.json({
    token: signAdmin(admin.id, admin.email),
    admin: {
      id: admin.id,
      email: admin.email,
      displayName: admin.display_name,
      role: admin.role
    }
  });
});




// --------------------------------------------------
// CURRENT ADMINISTRATOR PROFILE
// --------------------------------------------------
app.get("/api/admin/me", requireAdmin, async (req: AuthRequest, res) => {
  const result = await pool.query(
    `SELECT id,email,display_name,role,is_active
     FROM admins WHERE id=$1 LIMIT 1`,
    [req.auth.adminId]
  );
  if (!result.rowCount) return res.status(404).json({ error: "Administrator account not found." });
  const admin = result.rows[0];
  return res.json({ admin: {
    id: admin.id, email: admin.email, displayName: admin.display_name,
    role: admin.role, isActive: admin.is_active
  }});
});

// --------------------------------------------------
// SUPER-ADMIN-ONLY ADMINISTRATOR MANAGEMENT
// --------------------------------------------------
app.get("/api/admin/admins", requireAdmin, requireSuperAdmin, async (_req, res) => {
  const result = await pool.query(
    `SELECT id,email,display_name,role,is_active,created_at,updated_at
     FROM admins ORDER BY created_at ASC, lower(email) ASC`
  );
  return res.json({ admins: result.rows.map((a: any) => ({
    id: a.id, email: a.email, displayName: a.display_name, role: a.role,
    isActive: a.is_active, createdAt: a.created_at, updatedAt: a.updated_at
  })) });
});

app.post("/api/admin/admins", requireAdmin, requireSuperAdmin, async (req, res) => {
  const parsed = z.object({
    email: z.string().trim().email().max(254),
    displayName: z.string().trim().min(2).max(150),
    password: z.string().min(8).max(200),
    role: z.enum(["admin", "super_admin"]).default("admin")
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter a valid name, email, password (at least 8 characters) and role." });

  try {
    const passwordHash = await bcrypt.hash(parsed.data.password, 12);
    const result = await pool.query(
      `INSERT INTO admins(email,password_hash,display_name,role,is_active,updated_at)
       VALUES(lower($1),$2,$3,$4,TRUE,now())
       RETURNING id,email,display_name,role,is_active,created_at`,
      [parsed.data.email, passwordHash, parsed.data.displayName, parsed.data.role]
    );
    const a = result.rows[0];
    return res.status(201).json({ admin: {
      id: a.id, email: a.email, displayName: a.display_name, role: a.role,
      isActive: a.is_active, createdAt: a.created_at
    }});
  } catch (error: any) {
    if (error?.code === "23505") return res.status(409).json({ error: "An administrator with this email already exists." });
    console.error("Administrator creation failed:", error);
    return res.status(500).json({ error: "Could not create administrator." });
  }
});

app.put("/api/admin/admins/:adminId", requireAdmin, requireSuperAdmin, async (req, res) => {
  const adminId = req.params.adminId;
  if (typeof adminId !== "string" || !z.string().uuid().safeParse(adminId).success) {
    return res.status(400).json({ error: "Invalid administrator ID." });
  }
  const parsed = z.object({
    email: z.string().trim().email().max(254),
    displayName: z.string().trim().min(2).max(150),
    role: z.enum(["admin", "super_admin"]),
    password: z.string().min(8).max(200).optional().or(z.literal(""))
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter valid administrator details." });

  const client = await pool.connect();
  let tx = false;
  try {
    await client.query("BEGIN"); tx = true;
    await client.query("SELECT pg_advisory_xact_lock(726194205)");
    const current = await client.query("SELECT id,role,is_active FROM admins WHERE id=$1 FOR UPDATE", [adminId]);
    if (!current.rowCount) { await client.query("ROLLBACK"); tx=false; return res.status(404).json({ error: "Administrator not found." }); }
    const target = current.rows[0];
    if (target.role === "super_admin" && target.is_active && parsed.data.role !== "super_admin") {
      const count = await client.query("SELECT COUNT(*)::int AS count FROM admins WHERE role='super_admin' AND is_active=TRUE");
      if (Number(count.rows[0].count) <= 1) { await client.query("ROLLBACK"); tx=false; return res.status(409).json({ error: "The last active Super Admin cannot be demoted." }); }
    }
    const passwordHash = parsed.data.password ? await bcrypt.hash(parsed.data.password, 12) : null;
    const updated = await client.query(
      `UPDATE admins SET email=lower($2),display_name=$3,role=$4,
         password_hash=COALESCE($5,password_hash),updated_at=now()
       WHERE id=$1 RETURNING id,email,display_name,role,is_active,created_at,updated_at`,
      [adminId, parsed.data.email, parsed.data.displayName, parsed.data.role, passwordHash]
    );
    await client.query("COMMIT"); tx=false;
    const a=updated.rows[0];
    return res.json({ admin: { id:a.id,email:a.email,displayName:a.display_name,role:a.role,isActive:a.is_active,createdAt:a.created_at,updatedAt:a.updated_at } });
  } catch (error:any) {
    if(tx) await client.query("ROLLBACK").catch(()=>undefined);
    if(error?.code === "23505") return res.status(409).json({ error: "An administrator with this email already exists." });
    console.error("Administrator update failed:",error);
    return res.status(500).json({ error:"Could not update administrator." });
  } finally { client.release(); }
});

app.patch("/api/admin/admins/:adminId/status", requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const adminId=req.params.adminId;
  if(typeof adminId !== "string" || !z.string().uuid().safeParse(adminId).success) return res.status(400).json({error:"Invalid administrator ID."});
  const parsed=z.object({isActive:z.boolean()}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Provide a valid active status."});
  if(adminId===req.auth.adminId && parsed.data.isActive===false) return res.status(409).json({error:"You cannot deactivate the administrator account currently in use."});
  const client=await pool.connect(); let tx=false;
  try {
    await client.query("BEGIN"); tx=true;
    await client.query("SELECT pg_advisory_xact_lock(726194205)");
    const current=await client.query("SELECT id,role,is_active FROM admins WHERE id=$1 FOR UPDATE",[adminId]);
    if(!current.rowCount){await client.query("ROLLBACK");tx=false;return res.status(404).json({error:"Administrator not found."});}
    const a=current.rows[0];
    if(a.role === "super_admin" && a.is_active && !parsed.data.isActive){
      const count=await client.query("SELECT COUNT(*)::int AS count FROM admins WHERE role='super_admin' AND is_active=TRUE");
      if(Number(count.rows[0].count)<=1){await client.query("ROLLBACK");tx=false;return res.status(409).json({error:"The last active Super Admin cannot be deactivated."});}
    }
    const updated=await client.query("UPDATE admins SET is_active=$2,updated_at=now() WHERE id=$1 RETURNING id,email,display_name,role,is_active",[adminId,parsed.data.isActive]);
    await client.query("COMMIT");tx=false;
    const row=updated.rows[0];
    return res.json({admin:{id:row.id,email:row.email,displayName:row.display_name,role:row.role,isActive:row.is_active}});
  }catch(error){if(tx)await client.query("ROLLBACK").catch(()=>undefined);console.error("Administrator status update failed:",error);return res.status(500).json({error:"Could not update administrator status."});}
  finally{client.release();}
});

app.delete("/api/admin/admins/:adminId", requireAdmin, requireSuperAdmin, async (req: AuthRequest, res) => {
  const adminId=req.params.adminId;
  if(typeof adminId !== "string" || !z.string().uuid().safeParse(adminId).success) return res.status(400).json({error:"Invalid administrator ID."});
  if(adminId===req.auth.adminId) return res.status(409).json({error:"You cannot delete the administrator account currently in use."});
  const client=await pool.connect();let tx=false;
  try{
    await client.query("BEGIN");tx=true;
    await client.query("SELECT pg_advisory_xact_lock(726194205)");
    const current=await client.query("SELECT id,role,is_active FROM admins WHERE id=$1 FOR UPDATE",[adminId]);
    if(!current.rowCount){await client.query("ROLLBACK");tx=false;return res.status(404).json({error:"Administrator not found."});}
    const a=current.rows[0];
    if(a.role==="super_admin"&&a.is_active){
      const count=await client.query("SELECT COUNT(*)::int AS count FROM admins WHERE role='super_admin' AND is_active=TRUE");
      if(Number(count.rows[0].count)<=1){await client.query("ROLLBACK");tx=false;return res.status(409).json({error:"The last active Super Admin cannot be deleted."});}
    }
    await client.query("DELETE FROM admin_test_drafts WHERE admin_id=$1",[adminId]);
    await client.query("DELETE FROM admins WHERE id=$1",[adminId]);
    await client.query("COMMIT");tx=false;
    return res.json({deleted:true,message:"Administrator deleted successfully."});
  }catch(error){if(tx)await client.query("ROLLBACK").catch(()=>undefined);console.error("Administrator deletion failed:",error);return res.status(409).json({error:"Could not delete administrator. The account may still be referenced by other records."});}
  finally{client.release();}
});


// --------------------------------------------------
// ADMIN REVIEW: CAMERA PROCTORING EVENTS FOR AN EXAM
// --------------------------------------------------
app.get("/api/admin/exams/:examId/proctoring-events", requireAdmin, async (req, res) => {
  const examId = req.params.examId;
  if (typeof examId !== "string" || !z.string().uuid().safeParse(examId).success) {
    return res.status(400).json({ error: "Invalid examination ID." });
  }
  const exam = await pool.query("SELECT id FROM exams WHERE id=$1 LIMIT 1", [examId]);
  if (!exam.rowCount) return res.status(404).json({ error: "Examination not found." });

  const result = await pool.query(
    `SELECT pe.id,pe.event_type,pe.severity,pe.details,pe.created_at,
            st.roll_number,st.full_name AS student_name
     FROM exam_proctoring_events pe
     JOIN exam_sessions es ON es.id=pe.session_id
     JOIN students st ON st.id=es.student_id
     WHERE es.exam_id=$1
     ORDER BY pe.created_at DESC
     LIMIT 2000`,
    [examId]
  );
  return res.json({ events: result.rows.map((row: any) => ({
    id: Number(row.id), eventType: row.event_type, severity: row.severity,
    details: row.details, createdAt: row.created_at,
    rollNumber: row.roll_number, studentName: row.student_name
  })) });
});


// --------------------------------------------------
// GET ALL EXAMINATIONS
// --------------------------------------------------

app.get(
  "/api/admin/exams",
  requireAdmin,
  async (_req: AuthRequest, res) => {
    const result = await pool.query(
      `SELECT id,title,is_published,starts_at,ends_at,created_at
       FROM exams
       ORDER BY created_at DESC`
    );

    return res.json({
      exams: result.rows
    });
  }
);


// --------------------------------------------------
// ADMIN: COMBINED STUDENT SUBMISSION REPORT (ALL EXAMINATIONS)
// --------------------------------------------------
app.get(
  "/api/admin/submission-report/all",
  requireAdmin,
  async (_req: AuthRequest, res) => {
    try {
      const report = await pool.query(
        `SELECT
           es.id AS session_id,
           e.title AS exam_title,
           COALESCE(es.login_name, st.full_name, '') AS student_name,
           es.login_course AS course,
           es.login_passing_year AS passing_year,
           es.login_section AS section,
           st.roll_number,
           es.entered_email AS email,
           es.status,
           es.submission_reason,
           es.started_at,
           es.submitted_at,
           COALESCE(SUM(sb.marks_obtained),0) AS marks_obtained,
           COALESCE(SUM(sb.total_marks),0) AS total_marks
         FROM exam_sessions es
         JOIN exams e ON e.id=es.exam_id
         JOIN students st ON st.id=es.student_id
         LEFT JOIN submissions sb ON sb.session_id=es.id
         WHERE es.submitted_at IS NOT NULL
         GROUP BY es.id,e.title,st.full_name,st.roll_number
         ORDER BY es.submitted_at DESC NULLS LAST, es.started_at DESC NULLS LAST, e.title ASC`,
        []
      );

      return res.json({
        count: report.rows.length,
        students: report.rows
      });
    } catch (error) {
      console.error("Admin bulk submission report failed:", error);
      return res.status(500).json({ error: "Could not generate the combined student submission report." });
    }
  }
);


// --------------------------------------------------
// CREATE EXAMINATION
// --------------------------------------------------

// --------------------------------------------------
// ADMIN: STUDENT SUBMISSION REPORT FOR AN EXAMINATION
// --------------------------------------------------
app.get(
  "/api/admin/exams/:examId/submission-report",
  requireAdmin,
  async (req: AuthRequest, res) => {
    const examId = req.params.examId;
    if (typeof examId !== "string" || !z.string().uuid().safeParse(examId).success) {
      return res.status(400).json({ error: "Invalid examination ID." });
    }

    try {
      const report = await pool.query(
        `SELECT
           es.id AS session_id,
           e.title AS exam_title,
           COALESCE(es.login_name, st.full_name, '') AS student_name,
           es.login_course AS course,
           es.login_passing_year AS passing_year,
           es.login_section AS section,
           st.roll_number,
           es.entered_email AS email,
           es.status,
           es.submission_reason,
           es.started_at,
           es.submitted_at,
           COALESCE(SUM(sb.marks_obtained),0) AS marks_obtained,
           COALESCE(SUM(sb.total_marks),0) AS total_marks
         FROM exam_sessions es
         JOIN exams e ON e.id=es.exam_id
         JOIN students st ON st.id=es.student_id
         LEFT JOIN submissions sb ON sb.session_id=es.id
         WHERE es.exam_id=$1
           AND es.submitted_at IS NOT NULL
           AND es.status IN ('submitted','evaluated')
         GROUP BY es.id,e.title,st.full_name,st.roll_number
         ORDER BY es.submitted_at DESC NULLS LAST, es.started_at DESC NULLS LAST`,
        [examId]
      );

      return res.json({
        examId,
        count: report.rows.length,
        students: report.rows
      });
    } catch (error) {
      console.error("Admin submission report failed:", error);
      return res.status(500).json({ error: "Could not generate student submission report." });
    }
  }
);


// --------------------------------------------------
// ADMIN: REMOVE AN EXAMINATION AND ITS RELATED DATA
// --------------------------------------------------
app.delete(
  "/api/admin/exams/:examId",
  requireAdmin,
  async (req: AuthRequest, res) => {
    const examId = req.params.examId;
    if (typeof examId !== "string" || !z.string().uuid().safeParse(examId).success) {
      return res.status(400).json({ error: "Invalid examination ID." });
    }

    const client = await pool.connect();
    let transactionStarted = false;

    try {
      await client.query("BEGIN");
      transactionStarted = true;

      const exam = await client.query(
        "SELECT id,title FROM exams WHERE id=$1 FOR UPDATE",
        [examId]
      );

      if (!exam.rowCount) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        return res.status(404).json({ error: "Examination not found." });
      }

      const activeSessions = await client.query(
        `SELECT COUNT(*)::int AS count
         FROM exam_sessions
         WHERE exam_id=$1 AND status='active'`,
        [examId]
      );

      if (Number(activeSessions.rows[0].count) > 0) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        return res.status(409).json({
          error: "This examination has an active student session. It cannot be removed until the session is completed."
        });
      }

      // Remove dependent records first so historical submissions, violations,
      // captures, drafts, test cases and questions do not become orphaned.
      await client.query(
        `DELETE FROM submissions
         WHERE session_id IN (SELECT id FROM exam_sessions WHERE exam_id=$1)`,
        [examId]
      );
      await client.query(
        `DELETE FROM violations
         WHERE session_id IN (SELECT id FROM exam_sessions WHERE exam_id=$1)`,
        [examId]
      );
      await client.query(
        `DELETE FROM webcam_captures
         WHERE session_id IN (SELECT id FROM exam_sessions WHERE exam_id=$1)`,
        [examId]
      );
      await client.query(
        `DELETE FROM exam_camera_captures
         WHERE session_id IN (SELECT id FROM exam_sessions WHERE exam_id=$1)`,
        [examId]
      );
      await client.query("DELETE FROM admin_test_drafts WHERE exam_id=$1", [examId]);
      await client.query(
        `DELETE FROM test_cases
         WHERE question_id IN (SELECT id FROM questions WHERE exam_id=$1)`,
        [examId]
      );
      await client.query("DELETE FROM questions WHERE exam_id=$1", [examId]);
      await client.query("DELETE FROM exam_sessions WHERE exam_id=$1", [examId]);
      await client.query("DELETE FROM exams WHERE id=$1", [examId]);

      await client.query("COMMIT");
      transactionStarted = false;

      return res.json({
        message: `Examination "${exam.rows[0].title}" and its associated data were removed successfully.`
      });
    } catch (error) {
      if (transactionStarted) {
        await client.query("ROLLBACK").catch(() => undefined);
      }
      console.error("Admin examination removal failed:", error);
      return res.status(500).json({
        error: "Could not remove the examination. No partial deletion was committed. Check the backend logs."
      });
    } finally {
      client.release();
    }
  }
);


app.post(
  "/api/admin/exams",
  requireAdmin,
  async (req: AuthRequest, res) => {
    const parsed = z.object({
      title: z.string().trim().min(3).max(150),
      durationMinutes: z.number().int().min(1).max(600),
      maxViolations: z.number().int().min(0).max(20),
      captureIntervalSeconds: z.number().int().min(10).max(3600),
      startsAt: z.string().min(1).refine(value => !Number.isNaN(Date.parse(value)), "Invalid start date/time"),
      endsAt: z.string().min(1).refine(value => !Number.isNaN(Date.parse(value)), "Invalid end date/time"),
      isPublished: z.boolean().default(false)
    }).safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({
        error: "Enter a valid title and examination settings."
      });
    }

    const {
      title,
      durationMinutes,
      maxViolations,
      captureIntervalSeconds,
      startsAt,
      endsAt,
      isPublished
    } = parsed.data;

    if (new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
      return res.status(400).json({
        error: "Examination end time must be later than its start time."
      });
    }

    try {
      const existing = await pool.query(
        `SELECT id
         FROM exams
         WHERE LOWER(TRIM(title))=LOWER(TRIM($1))
         LIMIT 1`,
        [title]
      );

      if (existing.rowCount) {
        return res.status(409).json({
          error: "An examination with this title already exists."
        });
      }

      const result = await pool.query(
        `INSERT INTO exams
         (title,duration_seconds,max_violations,capture_interval_seconds,starts_at,ends_at,is_published)
         VALUES($1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7)
         RETURNING id,title,is_published,starts_at,ends_at,created_at`,
        [
          title,
          durationMinutes * 60,
          maxViolations,
          captureIntervalSeconds,
          startsAt,
          endsAt,
          isPublished
        ]
      );

      return res.status(201).json({
        message: "Examination created successfully.",
        exam: result.rows[0]
      });

    } catch (error) {
      console.error("Admin examination creation failed:", error);

      return res.status(500).json({
        error: "Could not create the examination. Check the backend terminal."
      });
    }
  }
);


// --------------------------------------------------
// GET QUESTIONS FOR AN EXAMINATION
// --------------------------------------------------

app.get(
  "/api/admin/exams/:examId/questions",
  requireAdmin,
  async (req: AuthRequest, res) => {
    const exam = await pool.query(
      "SELECT id FROM exams WHERE id=$1",
      [req.params.examId]
    );

    if (!exam.rowCount) {
      return res.status(404).json({
        error: "Examination not found."
      });
    }

    const result = await pool.query(
      `SELECT
         q.id,
         q.title,
         q.problem_statement,
         q.input_description,
         q.output_description,
         q.question_order,
         q.marks,
         q.time_limit_seconds,
         q.allowed_languages,
         COALESCE(
           json_agg(
             json_build_object(
               'id',tc.id,
               'input',tc.input_data,
               'expectedOutput',tc.expected_output,
               'marks',tc.marks,
               'order',tc.test_order
             )
           ) FILTER (
             WHERE tc.id IS NOT NULL AND tc.is_hidden=FALSE
           ),
           '[]'
         ) AS sample_cases
       FROM questions q
       LEFT JOIN test_cases tc ON tc.question_id=q.id
       WHERE q.exam_id=$1
       GROUP BY q.id
       ORDER BY q.question_order`,
      [req.params.examId]
    );

    return res.json({
      questions: result.rows
    });
  }
);


// --------------------------------------------------
// CREATE QUESTION AND TEST CASES
// --------------------------------------------------

app.post(
  "/api/admin/exams/:examId/questions",
  requireAdmin,
  async (req: AuthRequest, res) => {
    const schema = z.object({
      title: z.string().trim().min(1).max(200),
      problemStatement: z.string().min(1).max(20000),
      inputDescription: z.string().max(10000).default(""),
      outputDescription: z.string().max(10000).default(""),
      marks: z.number().positive(),
      timeLimitSeconds: z.number().int().min(1).max(3600),
      memoryLimitKb: z.number().int().min(1024).max(1048576),
      executionTimeLimitSeconds: z.number().positive().max(30),
      allowedLanguages: z.array(
        z.enum(["c", "cpp", "java", "python", "javascript"])
      ).min(1),
      testCases: z.array(
        z.object({
          input: z.string().max(50000),
          expectedOutput: z.string().max(50000),
          isHidden: z.boolean().default(false),
          marks: z.number().nonnegative()
        })
      ).min(1).max(100)
    });

    const parsed = schema.safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({
        error: "Invalid question details or test cases.",
        details: parsed.error.flatten()
      });
    }

    const examId = req.params.examId;
    const data = parsed.data;
    const client = await pool.connect();

    let transactionStarted = false;

    try {
      await client.query("BEGIN");
      transactionStarted = true;

      const exam = await client.query(
        "SELECT id FROM exams WHERE id=$1",
        [examId]
      );

      if (!exam.rowCount) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return res.status(404).json({
          error: "Examination not found."
        });
      }

      const orderResult = await client.query(
        `SELECT COALESCE(MAX(question_order),0)+1 AS next_order
         FROM questions
         WHERE exam_id=$1`,
        [examId]
      );

      const questionId = crypto.randomUUID();
      const questionOrder = Number(orderResult.rows[0].next_order);

      await client.query(
        `INSERT INTO questions
         (
           id,exam_id,title,problem_statement,
           input_description,output_description,
           question_order,marks,time_limit_seconds,
           memory_limit_kb,execution_time_limit_seconds,
           allowed_languages
         )
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          questionId,
          examId,
          data.title,
          data.problemStatement,
          data.inputDescription,
          data.outputDescription,
          questionOrder,
          data.marks,
          data.timeLimitSeconds,
          data.memoryLimitKb,
          data.executionTimeLimitSeconds,
          data.allowedLanguages
        ]
      );

      for (let i = 0; i < data.testCases.length; i++) {
        const testCase = data.testCases[i];

        await client.query(
          `INSERT INTO test_cases
           (
             id,question_id,input_data,expected_output,
             is_hidden,marks,test_order
           )
           VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [
            crypto.randomUUID(),
            questionId,
            testCase.input,
            testCase.expectedOutput,
            testCase.isHidden,
            testCase.marks,
            i + 1
          ]
        );
      }

      await client.query("COMMIT");
      transactionStarted = false;

      return res.status(201).json({
        message: "Question created successfully.",
        questionId,
        questionOrder
      });

    } catch (error) {
      if (transactionStarted) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("Question creation rollback failed:", rollbackError);
        }
      }

      console.error("Question creation failed:", error);

      return res.status(500).json({
        error: "Could not create question. Check the backend terminal."
      });

    } finally {
      client.release();
    }
  }
);


// --------------------------------------------------
// PUBLISH / REPUBLISH EXAMINATION
// --------------------------------------------------

app.post(
  "/api/admin/exams/:examId/publish",
  requireAdmin,
  async (req: AuthRequest, res) => {
    const examId = req.params.examId;
    const schedule = z.object({
      startsAt: z.string().min(1).refine(value => !Number.isNaN(Date.parse(value)), "Invalid start date/time"),
      endsAt: z.string().min(1).refine(value => !Number.isNaN(Date.parse(value)), "Invalid end date/time")
    }).safeParse(req.body);

    if (!schedule.success) {
      return res.status(400).json({
        error: "Provide a valid new examination start and end date/time."
      });
    }

    const startsAt = new Date(schedule.data.startsAt);
    const endsAt = new Date(schedule.data.endsAt);
    if (endsAt.getTime() <= startsAt.getTime()) {
      return res.status(400).json({
        error: "The new examination end date/time must be later than the start date/time."
      });
    }

    try {
      const examResult = await pool.query(
        `SELECT id,title,is_published
         FROM exams
         WHERE id=$1`,
        [examId]
      );

      if (!examResult.rowCount) {
        return res.status(404).json({
          error: "Examination not found."
        });
      }

      const questionCount = await pool.query(
        `SELECT COUNT(*)::int AS count
         FROM questions
         WHERE exam_id=$1`,
        [examId]
      );

      if (Number(questionCount.rows[0].count) === 0) {
        return res.status(400).json({
          error: "Add at least one problem statement before publishing this examination."
        });
      }

      const testCaseCount = await pool.query(
        `SELECT COUNT(*)::int AS count
         FROM test_cases tc
         JOIN questions q ON q.id=tc.question_id
         WHERE q.exam_id=$1`,
        [examId]
      );

      if (Number(testCaseCount.rows[0].count) === 0) {
        return res.status(400).json({
          error: "Add at least one test case before publishing this examination."
        });
      }

      const updated = await pool.query(
        `UPDATE exams
         SET is_published=TRUE,
             starts_at=$2::timestamptz,
             ends_at=$3::timestamptz,
             publish_version=publish_version+1
         WHERE id=$1
         RETURNING id,title,is_published,starts_at,ends_at,publish_version`,
        [examId, startsAt.toISOString(), endsAt.toISOString()]
      );

      return res.json({
        message: examResult.rows[0].is_published
          ? "Examination republished successfully."
          : "Examination published successfully.",
        exam: updated.rows[0]
      });

    } catch (error) {
      console.error("Admin examination publish failed:", error);
      return res.status(500).json({
        error: "Could not publish examination. Check the backend terminal."
      });
    }
  }
);


// --------------------------------------------------
// GET ADMIN DRAFT
// --------------------------------------------------

app.get(
  "/api/admin/drafts/:examId/:questionId",
  requireAdmin,
  async (req: AuthRequest, res) => {
    const result = await pool.query(
      `SELECT d.language,d.source_code
       FROM admin_test_drafts d
       JOIN questions q ON q.id=d.question_id
       WHERE d.admin_id=$1
         AND d.exam_id=$2
         AND d.question_id=$3
         AND q.exam_id=d.exam_id`,
      [
        req.auth.adminId,
        req.params.examId,
        req.params.questionId
      ]
    );

    return res.json({
      draft: result.rows[0] || null
    });
  }
);


// --------------------------------------------------
// SAVE ADMIN DRAFT
// --------------------------------------------------

app.put(
  "/api/admin/drafts",
  requireAdmin,
  async (req: AuthRequest, res) => {
    const parsed = z.object({
      examId: z.string().uuid(),
      questionId: z.string().uuid(),
      language: z.enum(["c", "cpp", "java", "python", "javascript"]),
      sourceCode: z.string().max(200000)
    }).safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({
        error: "Invalid admin draft."
      });
    }

    const belongs = await pool.query(
      "SELECT id FROM questions WHERE id=$1 AND exam_id=$2",
      [parsed.data.questionId, parsed.data.examId]
    );

    if (!belongs.rowCount) {
      return res.status(404).json({
        error: "Question does not belong to this examination."
      });
    }

    await pool.query(
      `INSERT INTO admin_test_drafts
       (admin_id,exam_id,question_id,language,source_code,updated_at)
       VALUES($1,$2,$3,$4,$5,now())
       ON CONFLICT(admin_id,exam_id,question_id)
       DO UPDATE SET
         language=EXCLUDED.language,
         source_code=EXCLUDED.source_code,
         updated_at=now()`,
      [
        req.auth.adminId,
        parsed.data.examId,
        parsed.data.questionId,
        parsed.data.language,
        parsed.data.sourceCode
      ]
    );

    return res.json({ saved: true });
  }
);


// --------------------------------------------------
// ADMIN RUN SAMPLE TEST CASES OR CUSTOM INPUT
// --------------------------------------------------

app.post(
  "/api/admin/code/run-samples",
  requireAdmin,
  async (req: AuthRequest, res) => {
    const parsed = z.object({
      examId: z.string().uuid(),
      questionId: z.string().uuid(),
      language: z.enum(["c", "cpp", "java", "python", "javascript"]),
      sourceCode: z.string().max(200000),
      stdin: z.string().max(50000).optional()
    }).safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({
        error: "Invalid code execution request."
      });
    }

    const question = await pool.query(
      "SELECT * FROM questions WHERE id=$1 AND exam_id=$2",
      [parsed.data.questionId, parsed.data.examId]
    );

    if (!question.rowCount) {
      return res.status(404).json({
        error: "Question not found in this examination."
      });
    }

    const cases = await pool.query(
      `SELECT *
       FROM test_cases
       WHERE question_id=$1 AND is_hidden=FALSE
       ORDER BY test_order`,
      [parsed.data.questionId]
    );

    if (!cases.rowCount && parsed.data.stdin === undefined) {
      return res.status(400).json({
        error: "No visible sample test cases. Supply custom input."
      });
    }

    const inputs = parsed.data.stdin !== undefined
      ? [{ input: parsed.data.stdin, expectedOutput: null }]
      : cases.rows.map((item: any) => ({
          input: item.input_data,
          expectedOutput: item.expected_output
        }));

    const results = [];

    for (const testCase of inputs) {
      const execution = await execute(
        parsed.data.language,
        parsed.data.sourceCode,
        testCase.input,
        Number(question.rows[0].execution_time_limit_seconds),
        question.rows[0].memory_limit_kb
      );

      const actual = (execution.stdout ?? "")
        .replace(/\r\n/g, "\n")
        .trimEnd();

      const expected = testCase.expectedOutput === null
        ? null
        : String(testCase.expectedOutput)
            .replace(/\r\n/g, "\n")
            .trimEnd();

      results.push({
        input: testCase.input,
        expectedOutput: expected,
        actualOutput: execution.stdout,
        stderr: execution.stderr,
        compileOutput: execution.compile_output,
        status: execution.status?.description,
        passed: expected === null
          ? null
          : execution.status?.id === 3 && actual === expected
      });
    }

    return res.json({ results });
  }
);


// --------------------------------------------------
// ADMIN MANUAL EVALUATION INCLUDING HIDDEN CASES
// --------------------------------------------------

app.post(
  "/api/admin/code/evaluate",
  requireAdmin,
  async (req: AuthRequest, res) => {
    const parsed = z.object({
      examId: z.string().uuid(),
      questionId: z.string().uuid(),
      language: z.enum(["c", "cpp", "java", "python", "javascript"]),
      sourceCode: z.string().max(200000)
    }).safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({
        error: "Invalid manual evaluation request."
      });
    }

    const question = await pool.query(
      "SELECT * FROM questions WHERE id=$1 AND exam_id=$2",
      [parsed.data.questionId, parsed.data.examId]
    );

    if (!question.rowCount) {
      return res.status(404).json({
        error: "Question not found in this examination."
      });
    }

    const cases = await pool.query(
      `SELECT *
       FROM test_cases
       WHERE question_id=$1
       ORDER BY test_order`,
      [parsed.data.questionId]
    );

    const results = [];
    let marksAwarded = 0;
    let totalMarks = 0;

    for (const testCase of cases.rows) {
      totalMarks += Number(testCase.marks);

      const execution = await execute(
        parsed.data.language,
        parsed.data.sourceCode,
        testCase.input_data,
        Number(question.rows[0].execution_time_limit_seconds),
        question.rows[0].memory_limit_kb
      );

      const actual = (execution.stdout ?? "")
        .replace(/\r\n/g, "\n")
        .trimEnd();

      const expected = String(testCase.expected_output)
        .replace(/\r\n/g, "\n")
        .trimEnd();

      const passed =
        execution.status?.id === 3 &&
        actual === expected;

      if (passed) {
        marksAwarded += Number(testCase.marks);
      }

      results.push({
        testCase: testCase.test_order,
        hidden: testCase.is_hidden,
        passed,
        marks: Number(testCase.marks),
        marksAwarded: passed ? Number(testCase.marks) : 0,
        actualOutput: execution.stdout,
        status: execution.status?.description
      });
    }

    await pool.query(
      `INSERT INTO admin_test_drafts
       (admin_id,exam_id,question_id,language,source_code,updated_at)
       VALUES($1,$2,$3,$4,$5,now())
       ON CONFLICT(admin_id,exam_id,question_id)
       DO UPDATE SET
         language=EXCLUDED.language,
         source_code=EXCLUDED.source_code,
         updated_at=now()`,
      [
        req.auth.adminId,
        parsed.data.examId,
        parsed.data.questionId,
        parsed.data.language,
        parsed.data.sourceCode
      ]
    );

    return res.json({
      manuallyEvaluated: true,
      marksAwarded,
      totalMarks,
      results
    });
  }
);


// ==================================================
// START SERVER
// ==================================================

async function startServer() {
  // Additive migrations: preserve existing student and examination records.
  await pool.query(`
    ALTER TABLE admins
      ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'admin',
      ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid='admins'::regclass AND conname='admins_role_check'
      ) THEN
        ALTER TABLE admins ADD CONSTRAINT admins_role_check
          CHECK (role IN ('admin','super_admin'));
      END IF;
    END $$;

    CREATE UNIQUE INDEX IF NOT EXISTS admins_email_lower_unique
      ON admins (lower(email));
    CREATE INDEX IF NOT EXISTS admins_role_active_idx
      ON admins(role,is_active);

    ALTER TABLE students
      ADD COLUMN IF NOT EXISTS registered_email TEXT;

    CREATE UNIQUE INDEX IF NOT EXISTS students_registered_email_unique
      ON students (lower(registered_email))
      WHERE registered_email IS NOT NULL AND registered_email <> '';

    ALTER TABLE otp_challenges
      ADD COLUMN IF NOT EXISTS student_name TEXT,
      ADD COLUMN IF NOT EXISTS course TEXT,
      ADD COLUMN IF NOT EXISTS passing_year INTEGER,
      ADD COLUMN IF NOT EXISTS section TEXT,
      ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'login';

    ALTER TABLE exams
      ADD COLUMN IF NOT EXISTS publish_version INTEGER NOT NULL DEFAULT 1;

    ALTER TABLE exam_sessions
      ADD COLUMN IF NOT EXISTS login_name TEXT,
      ADD COLUMN IF NOT EXISTS login_course TEXT,
      ADD COLUMN IF NOT EXISTS login_passing_year INTEGER,
      ADD COLUMN IF NOT EXISTS login_section TEXT,
      ADD COLUMN IF NOT EXISTS publish_version INTEGER NOT NULL DEFAULT 1;

    -- A student may have one separate session for each publication version.
    -- Remove any old table-level UNIQUE constraint on (exam_id, student_id).
    DO $$
    DECLARE constraint_row RECORD;
    BEGIN
      FOR constraint_row IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid='exam_sessions'::regclass
          AND contype='u'
          AND (
            SELECT array_agg(attribute.attname::text ORDER BY attribute.attname::text)
            FROM unnest(conkey) AS key_column(attnum)
            JOIN pg_attribute attribute
              ON attribute.attrelid=pg_constraint.conrelid
             AND attribute.attnum=key_column.attnum
          ) = ARRAY['exam_id','student_id']::text[]
      LOOP
        EXECUTE format('ALTER TABLE exam_sessions DROP CONSTRAINT %I', constraint_row.conname);
      END LOOP;
    END $$;

    -- Also remove an equivalent standalone unique index, if the old schema
    -- created one instead of a table constraint.
    DO $$
    DECLARE index_row RECORD;
    BEGIN
      FOR index_row IN
        SELECT namespace.nspname AS schema_name, index_class.relname AS index_name
        FROM pg_index index_info
        JOIN pg_class index_class ON index_class.oid=index_info.indexrelid
        JOIN pg_namespace namespace ON namespace.oid=index_class.relnamespace
        WHERE index_info.indrelid='exam_sessions'::regclass
          AND index_info.indisunique
          AND NOT index_info.indisprimary
          AND NOT EXISTS (
            SELECT 1 FROM pg_constraint attached_constraint
            WHERE attached_constraint.conindid=index_info.indexrelid
          )
          AND (
            SELECT array_agg(attribute.attname::text ORDER BY attribute.attname::text)
            FROM unnest(index_info.indkey) WITH ORDINALITY AS key_column(attnum, ordinal)
            JOIN pg_attribute attribute
              ON attribute.attrelid=index_info.indrelid
             AND attribute.attnum=key_column.attnum
            WHERE key_column.ordinal <= index_info.indnkeyatts
          ) = ARRAY['exam_id','student_id']::text[]
      LOOP
        EXECUTE format('DROP INDEX %I.%I', index_row.schema_name, index_row.index_name);
      END LOOP;
    END $$;

    CREATE INDEX IF NOT EXISTS exam_sessions_student_exam_version_started_idx
      ON exam_sessions(student_id, exam_id, publish_version, started_at DESC);

    CREATE TABLE IF NOT EXISTS exam_camera_captures (
      id BIGSERIAL PRIMARY KEY,
      session_id UUID NOT NULL REFERENCES exam_sessions(id) ON DELETE CASCADE,
      captured_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      image_data BYTEA NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'image/jpeg',
      image_width INTEGER NOT NULL,
      image_height INTEGER NOT NULL,
      byte_size INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS exam_camera_captures_session_time_idx
      ON exam_camera_captures(session_id, captured_at DESC);

    CREATE TABLE IF NOT EXISTS exam_proctoring_events (
      id BIGSERIAL PRIMARY KEY,
      session_id UUID NOT NULL REFERENCES exam_sessions(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'warning' CHECK (severity IN ('warning','review')),
      details JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE INDEX IF NOT EXISTS exam_proctoring_events_session_time_idx
      ON exam_proctoring_events(session_id, created_at DESC);
  `);

  // Bootstrap only the explicitly configured account. Never select or promote
  // an arbitrary administrator. Existing active Super Admins are preserved.
  const configuredSuperAdminEmail = String(process.env.SUPER_ADMIN_EMAIL || "").trim().toLowerCase();
  if (!configuredSuperAdminEmail) {
    throw new Error("SUPER_ADMIN_EMAIL must be configured before the API can start.");
  }
  const activeSuperAdmin = await pool.query(
    "SELECT id FROM admins WHERE role='super_admin' AND is_active=TRUE LIMIT 1"
  );
  if (!activeSuperAdmin.rowCount) {
    const configuredAdmin = await pool.query(
      "SELECT id FROM admins WHERE lower(email)=lower($1) LIMIT 1",
      [configuredSuperAdminEmail]
    );
    if (!configuredAdmin.rowCount) {
      throw new Error(`SUPER_ADMIN_EMAIL (${configuredSuperAdminEmail}) does not match an existing administrator account.`);
    }
    await pool.query(
      "UPDATE admins SET role='super_admin',is_active=TRUE,updated_at=now() WHERE id=$1",
      [configuredAdmin.rows[0].id]
    );
    console.log(`Bootstrapped Super Admin: ${configuredSuperAdminEmail}`);
  }

  app.listen(
    Number(process.env.PORT || 4000),
    () => {
      console.log(`API listening on ${process.env.PORT || 4000}`);
    }
  );
}

startServer().catch((error) => {
  console.error("Could not apply database migrations or start API:", error);
  process.exit(1);
});
