import express from "express";
import cors from "cors";
import helmet from "helmet";
import dotenv from "dotenv";
import nodemailer from "nodemailer";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { pool } from "./db.js";
import { hashOtp, signStudent, signSession, signAdmin, requireStudent, requireStudentSession, requireAdmin } from "./auth.js";
import { execute } from "./judge0.js";
dotenv.config();
const app = express();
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
        rollNumber: z.string().trim().min(1).max(80),
        email: z.string().trim().email().max(254)
    }).safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({
            error: "Enter a valid roll number and email."
        });
    }
    const rollNumber = parsed.data.rollNumber;
    const email = parsed.data.email.toLowerCase();
    const student = await pool.query("SELECT id FROM students WHERE roll_number=$1", [rollNumber]);
    if (!student.rowCount) {
        return res.status(404).json({
            error: "Roll number not found."
        });
    }
    const otp = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    await pool.query(`INSERT INTO otp_challenges
     (roll_number,email,otp_hash,expires_at)
     VALUES($1,$2,$3,now()+interval '5 minutes')`, [rollNumber, email, hashOtp(otp)]);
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
        const challengeResult = await client.query(`SELECT *
       FROM otp_challenges
       WHERE roll_number=$1
         AND lower(email)=$2
         AND consumed_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`, [rollNumber, email]);
        if (!challengeResult.rowCount) {
            await client.query("ROLLBACK");
            transactionStarted = false;
            return res.status(400).json({
                error: "OTP not found or already used. Request a new OTP."
            });
        }
        const challenge = challengeResult.rows[0];
        if (new Date(challenge.expires_at).getTime() <= Date.now() ||
            Number(challenge.attempts) >= 5) {
            await client.query("UPDATE otp_challenges SET consumed_at=now() WHERE id=$1", [challenge.id]);
            await client.query("COMMIT");
            transactionStarted = false;
            return res.status(400).json({
                error: "OTP expired or attempt limit reached. Request a new OTP."
            });
        }
        await client.query("UPDATE otp_challenges SET attempts=attempts+1 WHERE id=$1", [challenge.id]);
        if (hashOtp(otp) !== challenge.otp_hash) {
            await client.query("COMMIT");
            transactionStarted = false;
            return res.status(400).json({
                error: "Incorrect OTP. Check the latest email or request a new OTP."
            });
        }
        const studentResult = await client.query(`SELECT id,roll_number,full_name
       FROM students
       WHERE roll_number=$1`, [rollNumber]);
        if (!studentResult.rowCount) {
            await client.query("ROLLBACK");
            transactionStarted = false;
            return res.status(404).json({
                error: "Student roll number was not found."
            });
        }
        const student = studentResult.rows[0];
        await client.query("UPDATE otp_challenges SET consumed_at=now() WHERE id=$1", [challenge.id]);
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
    }
    catch (error) {
        if (transactionStarted) {
            try {
                await client.query("ROLLBACK");
            }
            catch (rollbackError) {
                console.error("OTP rollback failed:", rollbackError);
            }
        }
        console.error("OTP verification failed:", error);
        return res.status(500).json({
            error: "Login failed. Check the backend terminal."
        });
    }
    finally {
        client.release();
    }
});
// ==================================================
// STUDENT DASHBOARD
// ==================================================
app.get("/api/student/dashboard", requireStudent, async (req, res) => {
    const studentId = req.auth.studentId;
    if (!studentId) {
        return res.status(401).json({
            error: "Student authentication required."
        });
    }
    const studentResult = await pool.query(`SELECT id,roll_number,full_name
       FROM students
       WHERE id=$1`, [studentId]);
    if (!studentResult.rowCount) {
        return res.status(404).json({
            error: "Student account not found."
        });
    }
    const examsResult = await pool.query(`SELECT
         e.id,
         e.title,
         e.duration_seconds,
         e.max_violations,
         e.capture_interval_seconds,
         e.starts_at,
         e.ends_at,
         e.created_at,
         s.id AS session_id,
         s.started_at,
         s.deadline_at,
         s.submitted_at,
         s.submission_reason,
         s.status AS session_status,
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
         ORDER BY es.started_at DESC
         LIMIT 1
       ) s ON TRUE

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
         e.created_at DESC`, [studentId]);
    const exams = examsResult.rows.map((exam) => {
        let status = "Active";
        if (exam.session_status === "active" &&
            new Date(exam.deadline_at).getTime() > Date.now()) {
            status = "In Progress";
        }
        else if (exam.session_status === "active" &&
            new Date(exam.deadline_at).getTime() <= Date.now()) {
            status = "Expired";
        }
        else if (exam.session_status === "submitted" ||
            exam.session_status === "evaluated") {
            status = "Completed";
        }
        else if (exam.starts_at &&
            new Date(exam.starts_at).getTime() > Date.now()) {
            status = "Upcoming";
        }
        else if (exam.ends_at &&
            new Date(exam.ends_at).getTime() < Date.now()) {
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
            startedAt: exam.started_at,
            deadlineAt: exam.deadline_at,
            submittedAt: exam.submitted_at,
            submissionReason: exam.submission_reason,
            marksObtained: Number(exam.marks_obtained),
            totalMarks: Number(exam.total_marks),
            passedCount: Number(exam.passed_count),
            failedCount: Number(exam.failed_count)
        };
    });
    const history = exams
        .filter((exam) => exam.status === "Completed")
        .map((exam) => ({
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
});
// ==================================================
// START OR RESUME AN EXAMINATION
// ==================================================
app.post("/api/student/exams/:examId/start", requireStudent, async (req, res) => {
    const examId = req.params.examId;
    const studentId = req.auth.studentId;
    if (!studentId) {
        return res.status(401).json({
            error: "Student authentication required."
        });
    }
    if (typeof examId !== "string" ||
        !z.string().uuid().safeParse(examId).success) {
        return res.status(400).json({
            error: "Invalid examination ID."
        });
    }
    const client = await pool.connect();
    let transactionStarted = false;
    try {
        await client.query("BEGIN");
        transactionStarted = true;
        const examResult = await client.query(`SELECT *
         FROM exams
         WHERE id=$1 AND is_published=TRUE
         FOR UPDATE`, [examId]);
        if (!examResult.rowCount) {
            await client.query("ROLLBACK");
            transactionStarted = false;
            return res.status(404).json({
                error: "Published examination not found."
            });
        }
        const exam = examResult.rows[0];
        if (exam.starts_at &&
            new Date(exam.starts_at).getTime() > Date.now()) {
            await client.query("ROLLBACK");
            transactionStarted = false;
            return res.status(403).json({
                error: "This examination has not started yet.",
                startsAt: exam.starts_at
            });
        }
        if (exam.ends_at &&
            new Date(exam.ends_at).getTime() < Date.now()) {
            await client.query("ROLLBACK");
            transactionStarted = false;
            return res.status(403).json({
                error: "The examination schedule has ended."
            });
        }
        const existingResult = await client.query(`SELECT *
         FROM exam_sessions
         WHERE exam_id=$1 AND student_id=$2
         ORDER BY started_at DESC
         LIMIT 1
         FOR UPDATE`, [examId, studentId]);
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
                await client.query(`UPDATE exam_sessions
             SET status='submitted',
                 submitted_at=COALESCE(submitted_at,now()),
                 submission_reason=COALESCE(submission_reason,'time_expired')
             WHERE id=$1 AND status='active'`, [session.id]);
                await client.query("COMMIT");
                transactionStarted = false;
                return res.status(409).json({
                    error: "The examination time has expired. The session cannot be resumed."
                });
            }
        }
        else {
            const created = await client.query(`INSERT INTO exam_sessions
           (
             exam_id,
             student_id,
             entered_email,
             started_at,
             deadline_at
           )
           SELECT
             $1,
             $2,
             lower(o.email),
             now(),
             now()+($3::integer * interval '1 second')
           FROM otp_challenges o
           WHERE o.roll_number=(
             SELECT roll_number FROM students WHERE id=$2
           )
           ORDER BY o.created_at DESC
           LIMIT 1
           RETURNING *`, [
                examId,
                studentId,
                Number(exam.duration_seconds)
            ]);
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
            status: session.status,
            resumed: Boolean(existingResult.rowCount)
        });
    }
    catch (error) {
        if (transactionStarted) {
            try {
                await client.query("ROLLBACK");
            }
            catch (rollbackError) {
                console.error("Start exam rollback failed:", rollbackError);
            }
        }
        console.error("Start exam failed:", error);
        return res.status(500).json({
            error: "Could not start the examination. Check the backend terminal."
        });
    }
    finally {
        client.release();
    }
});
// ==================================================
// STUDENT QUESTIONS
// ==================================================
app.get("/api/exam/:examId/questions", requireStudentSession, async (req, res) => {
    const examId = req.params.examId;
    const session = await pool.query(`SELECT *
       FROM exam_sessions
       WHERE id=$1 AND student_id=$2 AND exam_id=$3`, [req.auth.sessionId, req.auth.studentId, examId]);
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
    const questions = await pool.query(`SELECT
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
       ORDER BY q.question_order`, [examId]);
    return res.json({
        questions: questions.rows,
        deadlineAt: session.rows[0].deadline_at
    });
});
// ==================================================
// STUDENT DRAFT
// ==================================================
app.put("/api/submissions/draft", requireStudentSession, async (req, res) => {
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
    const session = await pool.query(`SELECT *
       FROM exam_sessions
       WHERE id=$1 AND student_id=$2 AND status='active'`, [req.auth.sessionId, req.auth.studentId]);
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
    const question = await pool.query(`SELECT id
       FROM questions
       WHERE id=$1 AND exam_id=$2`, [parsed.data.questionId, session.rows[0].exam_id]);
    if (!question.rowCount) {
        return res.status(404).json({
            error: "Question does not belong to this examination."
        });
    }
    await pool.query(`INSERT INTO submissions
       (session_id,question_id,language,source_code,status)
       VALUES($1,$2,$3,$4,'draft')
       ON CONFLICT(session_id,question_id)
       DO UPDATE SET
         language=EXCLUDED.language,
         source_code=EXCLUDED.source_code
       WHERE submissions.status='draft'`, [
        req.auth.sessionId,
        parsed.data.questionId,
        parsed.data.language,
        parsed.data.sourceCode
    ]);
    return res.json({ saved: true });
});
// ==================================================
// STUDENT RUN SAMPLE TEST CASES
// ==================================================
app.post("/api/code/run-samples", requireStudentSession, async (req, res) => {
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
    const session = await pool.query(`SELECT *
       FROM exam_sessions
       WHERE id=$1 AND student_id=$2 AND status='active'`, [req.auth.sessionId, req.auth.studentId]);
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
    const question = await pool.query(`SELECT *
       FROM questions
       WHERE id=$1 AND exam_id=$2`, [parsed.data.questionId, session.rows[0].exam_id]);
    if (!question.rowCount) {
        return res.status(404).json({
            error: "Question not found in this examination."
        });
    }
    const cases = await pool.query(`SELECT *
       FROM test_cases
       WHERE question_id=$1 AND is_hidden=FALSE
       ORDER BY test_order`, [parsed.data.questionId]);
    const results = [];
    for (const tc of cases.rows) {
        const result = await execute(parsed.data.language, parsed.data.sourceCode, tc.input_data, Number(question.rows[0].execution_time_limit_seconds), question.rows[0].memory_limit_kb);
        results.push({
            input: tc.input_data,
            expectedOutput: tc.expected_output,
            actualOutput: result.stdout,
            stderr: result.stderr,
            compileOutput: result.compile_output,
            status: result.status?.description
        });
    }
    return res.json({ results });
});
// ==================================================
// STUDENT SUBMISSION AND EVALUATION
// ==================================================
app.post("/api/exam/submit", requireStudentSession, async (req, res) => {
    const reason = String(req.body.reason || "manual").slice(0, 80);
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const sessionResult = await client.query(`SELECT *
         FROM exam_sessions
         WHERE id=$1 AND student_id=$2
         FOR UPDATE`, [req.auth.sessionId, req.auth.studentId]);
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
        await client.query(`UPDATE exam_sessions
         SET status='submitted',
             submitted_at=now(),
             submission_reason=$2
         WHERE id=$1 AND status='active'`, [req.auth.sessionId, reason]);
        await client.query("COMMIT");
    }
    catch (error) {
        await client.query("ROLLBACK");
        client.release();
        console.error("Submission start failed:", error);
        return res.status(500).json({
            error: "Could not submit the examination."
        });
    }
    client.release();
    try {
        const submissions = await pool.query(`SELECT *
         FROM submissions
         WHERE session_id=$1
           AND status IN ('draft','pending')`, [req.auth.sessionId]);
        for (const submission of submissions.rows) {
            const question = await pool.query("SELECT * FROM questions WHERE id=$1", [submission.question_id]);
            if (!question.rowCount)
                continue;
            const cases = await pool.query(`SELECT *
           FROM test_cases
           WHERE question_id=$1
           ORDER BY test_order`, [submission.question_id]);
            let marks = 0;
            let passed = 0;
            let failed = 0;
            const details = [];
            for (const tc of cases.rows) {
                try {
                    const result = await execute(submission.language, submission.source_code, tc.input_data, Number(question.rows[0].execution_time_limit_seconds), question.rows[0].memory_limit_kb);
                    const actual = (result.stdout ?? "")
                        .replace(/\r\n/g, "\n")
                        .trimEnd();
                    const expected = String(tc.expected_output)
                        .replace(/\r\n/g, "\n")
                        .trimEnd();
                    const isPassed = result.status?.id === 3 &&
                        actual === expected;
                    if (isPassed) {
                        marks += Number(tc.marks);
                        passed++;
                    }
                    else {
                        failed++;
                    }
                    details.push({
                        testCaseId: tc.id,
                        hidden: tc.is_hidden,
                        passed: isPassed,
                        marksAwarded: isPassed ? Number(tc.marks) : 0,
                        status: result.status?.description
                    });
                }
                catch {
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
            await pool.query(`UPDATE submissions
           SET status='evaluated',
               marks_obtained=$2,
               total_marks=$3,
               passed_count=$4,
               failed_count=$5,
               execution_details=$6
           WHERE id=$1`, [
                submission.id,
                marks,
                cases.rows.reduce((sum, item) => sum + Number(item.marks), 0),
                passed,
                failed,
                JSON.stringify(details)
            ]);
        }
        await pool.query(`UPDATE exam_sessions
         SET status='evaluated'
         WHERE id=$1 AND status='submitted'`, [req.auth.sessionId]);
        return res.json({
            status: "evaluated",
            message: "Examination submitted and evaluated."
        });
    }
    catch (error) {
        console.error("Examination evaluation failed:", error);
        return res.status(500).json({
            error: "Submission was recorded, but evaluation failed. Contact the administrator."
        });
    }
});
// ==================================================
// VIOLATION TRACKING
// ==================================================
app.post("/api/exam/violation", requireStudentSession, async (req, res) => {
    const type = String(req.body.type || "unknown").slice(0, 80);
    const session = await pool.query(`SELECT s.id,s.exam_id,s.status,e.max_violations
       FROM exam_sessions s
       JOIN exams e ON e.id=s.exam_id
       WHERE s.id=$1 AND s.student_id=$2`, [req.auth.sessionId, req.auth.studentId]);
    if (!session.rowCount || session.rows[0].status !== "active") {
        return res.status(403).json({
            error: "Active examination session not found."
        });
    }
    await pool.query(`INSERT INTO violations
       (session_id,violation_type,details)
       VALUES($1,$2,$3)`, [
        req.auth.sessionId,
        type,
        JSON.stringify({ source: "student_client" })
    ]);
    const count = await pool.query(`SELECT count(*)::int AS n
       FROM violations
       WHERE session_id=$1`, [req.auth.sessionId]);
    const shouldSubmit = count.rows[0].n >= Number(session.rows[0].max_violations);
    return res.json({
        count: count.rows[0].n,
        maxViolations: Number(session.rows[0].max_violations),
        shouldSubmit
    });
});
// ==================================================
// WEBCAM CAPTURE METADATA
// ==================================================
app.post("/api/exam/capture-metadata", requireStudentSession, async (req, res) => {
    const session = await pool.query(`SELECT id,status
       FROM exam_sessions
       WHERE id=$1 AND student_id=$2`, [req.auth.sessionId, req.auth.studentId]);
    if (!session.rowCount || session.rows[0].status !== "active") {
        return res.status(403).json({
            error: "Active examination session not found."
        });
    }
    // This endpoint records metadata only.
    // It does not store actual webcam image bytes.
    await pool.query(`INSERT INTO webcam_captures
       (session_id,upload_status)
       VALUES($1,'metadata_only')`, [req.auth.sessionId]);
    return res.status(202).json({
        accepted: true,
        note: "Metadata recorded; actual image storage is not configured."
    });
});
// ==================================================
// STUDENT RESULTS FOR CURRENT EXAMINATION
// ==================================================
app.get("/api/results/me", requireStudentSession, async (req, res) => {
    const session = await pool.query(`SELECT id,exam_id,status,submitted_at,submission_reason
       FROM exam_sessions
       WHERE id=$1 AND student_id=$2`, [req.auth.sessionId, req.auth.studentId]);
    if (!session.rowCount) {
        return res.status(404).json({
            error: "Session not found."
        });
    }
    const results = await pool.query(`SELECT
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
       ORDER BY q.question_order`, [req.auth.sessionId]);
    return res.json({
        session: session.rows[0],
        results: results.rows
    });
});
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
    const result = await pool.query(`SELECT id,email,password_hash,display_name
     FROM admins
     WHERE lower(email)=lower($1)`, [parsed.data.email]);
    if (!result.rowCount ||
        !(await bcrypt.compare(parsed.data.password, result.rows[0].password_hash))) {
        return res.status(401).json({
            error: "Invalid administrator credentials."
        });
    }
    const admin = result.rows[0];
    return res.json({
        token: signAdmin(admin.id, admin.email),
        admin: {
            email: admin.email,
            displayName: admin.display_name
        }
    });
});
// --------------------------------------------------
// GET ALL EXAMINATIONS
// --------------------------------------------------
app.get("/api/admin/exams", requireAdmin, async (_req, res) => {
    const result = await pool.query(`SELECT id,title,is_published,created_at
       FROM exams
       ORDER BY created_at DESC`);
    return res.json({
        exams: result.rows
    });
});
// --------------------------------------------------
// CREATE EXAMINATION
// --------------------------------------------------
app.post("/api/admin/exams", requireAdmin, async (req, res) => {
    const parsed = z.object({
        title: z.string().trim().min(3).max(150),
        durationMinutes: z.number().int().min(1).max(600),
        maxViolations: z.number().int().min(0).max(20),
        captureIntervalSeconds: z.number().int().min(10).max(3600),
        isPublished: z.boolean().default(false)
    }).safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({
            error: "Enter a valid title and examination settings."
        });
    }
    const { title, durationMinutes, maxViolations, captureIntervalSeconds, isPublished } = parsed.data;
    try {
        const existing = await pool.query(`SELECT id
         FROM exams
         WHERE LOWER(TRIM(title))=LOWER(TRIM($1))
         LIMIT 1`, [title]);
        if (existing.rowCount) {
            return res.status(409).json({
                error: "An examination with this title already exists."
            });
        }
        const result = await pool.query(`INSERT INTO exams
         (title,duration_seconds,max_violations,capture_interval_seconds,is_published)
         VALUES($1,$2,$3,$4,$5)
         RETURNING id,title,is_published,created_at`, [
            title,
            durationMinutes * 60,
            maxViolations,
            captureIntervalSeconds,
            isPublished
        ]);
        return res.status(201).json({
            message: "Examination created successfully.",
            exam: result.rows[0]
        });
    }
    catch (error) {
        console.error("Admin examination creation failed:", error);
        return res.status(500).json({
            error: "Could not create the examination. Check the backend terminal."
        });
    }
});
// --------------------------------------------------
// GET QUESTIONS FOR AN EXAMINATION
// --------------------------------------------------
app.get("/api/admin/exams/:examId/questions", requireAdmin, async (req, res) => {
    const exam = await pool.query("SELECT id FROM exams WHERE id=$1", [req.params.examId]);
    if (!exam.rowCount) {
        return res.status(404).json({
            error: "Examination not found."
        });
    }
    const result = await pool.query(`SELECT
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
       ORDER BY q.question_order`, [req.params.examId]);
    return res.json({
        questions: result.rows
    });
});
// --------------------------------------------------
// CREATE QUESTION AND TEST CASES
// --------------------------------------------------
app.post("/api/admin/exams/:examId/questions", requireAdmin, async (req, res) => {
    const schema = z.object({
        title: z.string().trim().min(1).max(200),
        problemStatement: z.string().min(1).max(20000),
        inputDescription: z.string().max(10000).default(""),
        outputDescription: z.string().max(10000).default(""),
        marks: z.number().positive(),
        timeLimitSeconds: z.number().int().min(1).max(3600),
        memoryLimitKb: z.number().int().min(1024).max(1048576),
        executionTimeLimitSeconds: z.number().positive().max(30),
        allowedLanguages: z.array(z.enum(["c", "cpp", "java", "python", "javascript"])).min(1),
        testCases: z.array(z.object({
            input: z.string().max(50000),
            expectedOutput: z.string().max(50000),
            isHidden: z.boolean().default(false),
            marks: z.number().nonnegative()
        })).min(1).max(100)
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
        const exam = await client.query("SELECT id FROM exams WHERE id=$1", [examId]);
        if (!exam.rowCount) {
            await client.query("ROLLBACK");
            transactionStarted = false;
            return res.status(404).json({
                error: "Examination not found."
            });
        }
        const orderResult = await client.query(`SELECT COALESCE(MAX(question_order),0)+1 AS next_order
         FROM questions
         WHERE exam_id=$1`, [examId]);
        const questionId = crypto.randomUUID();
        const questionOrder = Number(orderResult.rows[0].next_order);
        await client.query(`INSERT INTO questions
         (
           id,exam_id,title,problem_statement,
           input_description,output_description,
           question_order,marks,time_limit_seconds,
           memory_limit_kb,execution_time_limit_seconds,
           allowed_languages
         )
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [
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
        ]);
        for (let i = 0; i < data.testCases.length; i++) {
            const testCase = data.testCases[i];
            await client.query(`INSERT INTO test_cases
           (
             id,question_id,input_data,expected_output,
             is_hidden,marks,test_order
           )
           VALUES($1,$2,$3,$4,$5,$6,$7)`, [
                crypto.randomUUID(),
                questionId,
                testCase.input,
                testCase.expectedOutput,
                testCase.isHidden,
                testCase.marks,
                i + 1
            ]);
        }
        await client.query("COMMIT");
        transactionStarted = false;
        return res.status(201).json({
            message: "Question created successfully.",
            questionId,
            questionOrder
        });
    }
    catch (error) {
        if (transactionStarted) {
            try {
                await client.query("ROLLBACK");
            }
            catch (rollbackError) {
                console.error("Question creation rollback failed:", rollbackError);
            }
        }
        console.error("Question creation failed:", error);
        return res.status(500).json({
            error: "Could not create question. Check the backend terminal."
        });
    }
    finally {
        client.release();
    }
});
// --------------------------------------------------
// GET ADMIN DRAFT
// --------------------------------------------------
app.get("/api/admin/drafts/:examId/:questionId", requireAdmin, async (req, res) => {
    const result = await pool.query(`SELECT d.language,d.source_code
       FROM admin_test_drafts d
       JOIN questions q ON q.id=d.question_id
       WHERE d.admin_id=$1
         AND d.exam_id=$2
         AND d.question_id=$3
         AND q.exam_id=d.exam_id`, [
        req.auth.adminId,
        req.params.examId,
        req.params.questionId
    ]);
    return res.json({
        draft: result.rows[0] || null
    });
});
// --------------------------------------------------
// SAVE ADMIN DRAFT
// --------------------------------------------------
app.put("/api/admin/drafts", requireAdmin, async (req, res) => {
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
    const belongs = await pool.query("SELECT id FROM questions WHERE id=$1 AND exam_id=$2", [parsed.data.questionId, parsed.data.examId]);
    if (!belongs.rowCount) {
        return res.status(404).json({
            error: "Question does not belong to this examination."
        });
    }
    await pool.query(`INSERT INTO admin_test_drafts
       (admin_id,exam_id,question_id,language,source_code,updated_at)
       VALUES($1,$2,$3,$4,$5,now())
       ON CONFLICT(admin_id,exam_id,question_id)
       DO UPDATE SET
         language=EXCLUDED.language,
         source_code=EXCLUDED.source_code,
         updated_at=now()`, [
        req.auth.adminId,
        parsed.data.examId,
        parsed.data.questionId,
        parsed.data.language,
        parsed.data.sourceCode
    ]);
    return res.json({ saved: true });
});
// --------------------------------------------------
// ADMIN RUN SAMPLE TEST CASES OR CUSTOM INPUT
// --------------------------------------------------
app.post("/api/admin/code/run-samples", requireAdmin, async (req, res) => {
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
    const question = await pool.query("SELECT * FROM questions WHERE id=$1 AND exam_id=$2", [parsed.data.questionId, parsed.data.examId]);
    if (!question.rowCount) {
        return res.status(404).json({
            error: "Question not found in this examination."
        });
    }
    const cases = await pool.query(`SELECT *
       FROM test_cases
       WHERE question_id=$1 AND is_hidden=FALSE
       ORDER BY test_order`, [parsed.data.questionId]);
    if (!cases.rowCount && parsed.data.stdin === undefined) {
        return res.status(400).json({
            error: "No visible sample test cases. Supply custom input."
        });
    }
    const inputs = parsed.data.stdin !== undefined
        ? [{ input: parsed.data.stdin, expectedOutput: null }]
        : cases.rows.map((item) => ({
            input: item.input_data,
            expectedOutput: item.expected_output
        }));
    const results = [];
    for (const testCase of inputs) {
        const execution = await execute(parsed.data.language, parsed.data.sourceCode, testCase.input, Number(question.rows[0].execution_time_limit_seconds), question.rows[0].memory_limit_kb);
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
});
// --------------------------------------------------
// ADMIN MANUAL EVALUATION INCLUDING HIDDEN CASES
// --------------------------------------------------
app.post("/api/admin/code/evaluate", requireAdmin, async (req, res) => {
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
    const question = await pool.query("SELECT * FROM questions WHERE id=$1 AND exam_id=$2", [parsed.data.questionId, parsed.data.examId]);
    if (!question.rowCount) {
        return res.status(404).json({
            error: "Question not found in this examination."
        });
    }
    const cases = await pool.query(`SELECT *
       FROM test_cases
       WHERE question_id=$1
       ORDER BY test_order`, [parsed.data.questionId]);
    const results = [];
    let marksAwarded = 0;
    let totalMarks = 0;
    for (const testCase of cases.rows) {
        totalMarks += Number(testCase.marks);
        const execution = await execute(parsed.data.language, parsed.data.sourceCode, testCase.input_data, Number(question.rows[0].execution_time_limit_seconds), question.rows[0].memory_limit_kb);
        const actual = (execution.stdout ?? "")
            .replace(/\r\n/g, "\n")
            .trimEnd();
        const expected = String(testCase.expected_output)
            .replace(/\r\n/g, "\n")
            .trimEnd();
        const passed = execution.status?.id === 3 &&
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
    await pool.query(`INSERT INTO admin_test_drafts
       (admin_id,exam_id,question_id,language,source_code,updated_at)
       VALUES($1,$2,$3,$4,$5,now())
       ON CONFLICT(admin_id,exam_id,question_id)
       DO UPDATE SET
         language=EXCLUDED.language,
         source_code=EXCLUDED.source_code,
         updated_at=now()`, [
        req.auth.adminId,
        parsed.data.examId,
        parsed.data.questionId,
        parsed.data.language,
        parsed.data.sourceCode
    ]);
    return res.json({
        manuallyEvaluated: true,
        marksAwarded,
        totalMarks,
        results
    });
});
// ==================================================
// START SERVER
// ==================================================
app.listen(Number(process.env.PORT || 4000), () => {
    console.log(`API listening on ${process.env.PORT || 4000}`);
});
