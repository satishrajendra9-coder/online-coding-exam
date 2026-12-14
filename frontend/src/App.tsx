
import { useEffect, useRef, useState } from "react";
import Editor from "@monaco-editor/react";
import { api, setToken } from "./api";
import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";

type Sample = {
  id: string;
  input: string;
  expectedOutput: string;
  marks: string;
};

type Question = {
  id: string;
  title: string;
  problem_statement: string;
  input_description: string;
  output_description: string;
  time_limit_seconds: number;
  allowed_languages: string[];
  sample_cases: Sample[];
};

type Exam = {
  id: string;
  title: string;
  is_published: boolean;
  starts_at?: string | null;
  ends_at?: string | null;
};

type AdminTestCaseDraft = {
  input: string;
  expectedOutput: string;
  isHidden: boolean;
  marks: number;
};

type StudentExam = {
  id: string;
  title: string;
  durationMinutes: number;
  status: "Not Started" | "In Progress" | "Submitted" | "Violated" | "Upcoming" | "Closed" | "Expired";
  deadlineAt: string | null;
  startsAt: string | null;
  endsAt: string | null;
  violationCount: number;
  createdAt: string | null;
  startedAt: string | null;
  submittedAt: string | null;
  sortAt: string | null;
};

type VisibleTestResult = {
  testCaseId: string;
  passed: boolean;
  marksAwarded: number;
  status: string;
  actualOutput?: string | null;
  expectedOutput?: string | null;
};

type ExamResult = {
  session: {
    id: string;
    status: string;
    submittedAt: string | null;
    submissionReason: string | null;
  };
  summary: {
    marksAwarded: number;
    totalMarks: number;
    percentage: number;
    passedCount: number;
    failedCount: number;
    notAttemptedCount: number;
  };
  results: Array<{
    questionId: string;
    questionOrder: number;
    title: string;
    status: string;
    marksAwarded: number;
    totalMarks: number;
    passedCount: number;
    failedCount: number;
    notAttempted: boolean;
    visibleDetails: VisibleTestResult[];
    hiddenSummary: { total: number; passed: number; failed: number };
  }>;
};

const languages = [
  ["c", "C"],
  ["cpp", "C++"],
  ["java", "Java"],
  ["python", "Python"],
  ["javascript", "JavaScript"]
];

const starter: Record<string, string> = {
  c: '#include <stdio.h>\nint main(void) {\n    printf("Hello World\\n");\n    return 0;\n}',
  cpp: '#include <iostream>\nusing namespace std;\nint main() {\n    cout << "Hello World" << endl;\n    return 0;\n}',
  java: 'public class Main {\n    public static void main(String[] args) {\n        System.out.println("Hello World");\n    }\n}',
  python: 'print("Hello World")',
  javascript: 'console.log("Hello World");'
};

// Convert test-runner responses into readable output for students/admins.
function formatExecutionResults(results: any): string {
  if (!Array.isArray(results) || results.length === 0) {
    return "No test case results were returned.";
  }

  return results.map((item: any, index: number) => {
    const lines = [
      `TEST CASE ${index + 1}`,
      `Input: ${item?.input ?? "No input"}`,
      `Expected Output: ${item?.expectedOutput ?? "Not available"}`,
      `Your Output: ${item?.actualOutput ?? "No output"}`,
      `Status: ${item?.status ?? "Unknown"}`
    ];

    if (item?.passed === true) lines.push("Result: PASSED");
    else if (item?.passed === false) lines.push("Result: FAILED — output does not match the expected output");
    if (item?.compileOutput) lines.push(`Compilation Message:\n${item.compileOutput}`);
    if (item?.stderr) lines.push(`Runtime Error:\n${item.stderr}`);

    return lines.join("\n");
  }).join("\n\n------------------------------\n\n");
}

export default function App() {
  const [loginMode, setLoginMode] = useState<"student" | "admin">("student");
  const [authPage, setAuthPage] = useState<"login" | "register">("login");

  const [registrationName, setRegistrationName] = useState("");
  const [registrationRoll, setRegistrationRoll] = useState("");
  const [registrationEmail, setRegistrationEmail] = useState("");
  const [registrationOtp, setRegistrationOtp] = useState("");
  const [registrationOtpSent, setRegistrationOtpSent] = useState(false);

  const [studentName, setStudentName] = useState("");
  const [course, setCourse] = useState("");
  const [passingYear, setPassingYear] = useState("");
  const [section, setSection] = useState("");
  const [roll, setRoll] = useState("");
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [otpSent, setOtpSent] = useState(false);

  const [adminEmail, setAdminEmail] = useState("");
  const [adminPassword, setAdminPassword] = useState("");

  // Restore the base login session after a browser refresh. During an active
  // examination, `token` may temporarily become an exam-session token, while
  // `exam_auth_token` always keeps the original student/admin login token.
  const [role, setRole] = useState<"student" | "admin" | "">(() => {
    const savedRole = localStorage.getItem("exam_auth_role");
    return savedRole === "student" || savedRole === "admin" ? savedRole : "";
  });
  const [adminRole, setAdminRole] = useState<"super_admin" | "admin" | "">("");
  const [managedAdmins, setManagedAdmins] = useState<Array<{
    id: string; email: string; displayName: string; role: "super_admin" | "admin";
    isActive: boolean; createdAt?: string;
  }>>([]);
  const [adminFormId, setAdminFormId] = useState("");
  const [adminFormName, setAdminFormName] = useState("");
  const [adminFormEmail, setAdminFormEmail] = useState("");
  const [adminFormPassword, setAdminFormPassword] = useState("");
  const [adminFormRole, setAdminFormRole] = useState<"super_admin" | "admin">("admin");
  const [adminListLoading, setAdminListLoading] = useState(false);
  const [adminSaving, setAdminSaving] = useState(false);
  const [token, setAuthToken] = useState(() =>
    localStorage.getItem("exam_auth_token") || ""
  );
  const [studentToken, setStudentToken] = useState(() =>
    localStorage.getItem("exam_auth_role") === "student"
      ? localStorage.getItem("exam_auth_token") || ""
      : ""
  );
  const [resultData, setResultData] = useState<ExamResult | null>(null);

  const [questions, setQuestions] = useState<Question[]>([]);
  const [index, setIndex] = useState(0);
  const [language, setLanguage] = useState("c");
  const [codes, setCodes] = useState<Record<string, string>>({});

  const [deadline, setDeadline] = useState("");
  const [remaining, setRemaining] = useState(0);
  const [message, setMessage] = useState("");
  const [output, setOutput] = useState("");

  const [examStarted, setExamStarted] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraCaptureIntervalSeconds, setCameraCaptureIntervalSeconds] = useState(30);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const cameraCaptureTimerRef = useRef<number | null>(null);
  const cameraCaptureBusyRef = useRef(false);
  const submissionInProgressRef = useRef(false);
  const faceLandmarkerRef = useRef<FaceLandmarker | null>(null);
  const faceDetectionTimerRef = useRef<number | null>(null);
  const faceAbsentSinceRef = useRef<number | null>(null);
  const multipleFacesSinceRef = useRef<number | null>(null);
  const lookingAwaySinceRef = useRef<number | null>(null);
  const cameraObstructedSinceRef = useRef<number | null>(null);
  const proctoringEventCooldownRef = useRef<Record<string, number>>({});
  const [faceDetectionStatus, setFaceDetectionStatus] = useState("Not started");
  const [detectedFaceCount, setDetectedFaceCount] = useState(0);
  const [proctoringEvents, setProctoringEvents] = useState<Array<{
    id: number; eventType: string; severity: string; details: any;
    createdAt: string; rollNumber: string; studentName: string;
  }>>([]);
  const [proctoringEventsLoading, setProctoringEventsLoading] = useState(false);

  const [studentExams, setStudentExams] = useState<StudentExam[]>([]);
  // Keep the empty-state message hidden until the first dashboard request finishes.
  const [dashboardLoading, setDashboardLoading] = useState(() =>
    localStorage.getItem("exam_auth_role") === "student" &&
    Boolean(localStorage.getItem("exam_auth_token"))
  );
  const [dashboardLoaded, setDashboardLoaded] = useState(false);
  const [dashboardError, setDashboardError] = useState("");
  const [activeExamId, setActiveExamId] = useState("");
  const [activeExamTitle, setActiveExamTitle] = useState("");

  const [adminExams, setAdminExams] = useState<Exam[]>([]);
  const [adminExamId, setAdminExamId] = useState("");
  const [republishStartDate, setRepublishStartDate] = useState("");
  const [republishEndDate, setRepublishEndDate] = useState("");
  const [republishStartTime, setRepublishStartTime] = useState("");
  const [republishEndTime, setRepublishEndTime] = useState("");
  const [reportExamId, setReportExamId] = useState("");
  const [customInput, setCustomInput] = useState("");

  const [newExamTitle, setNewExamTitle] = useState("");
  const [newExamDuration, setNewExamDuration] = useState(60);
  const [newExamDate, setNewExamDate] = useState("");
  const [newExamStartTime, setNewExamStartTime] = useState("");
  const [newExamEndTime, setNewExamEndTime] = useState("");
  const [newExamViolations, setNewExamViolations] = useState(1);
  const [newExamPublished, setNewExamPublished] = useState(false);

  // Problem statement form shown after an examination is selected/created.
  const [newQuestionTitle, setNewQuestionTitle] = useState("");
  const [newQuestionProblem, setNewQuestionProblem] = useState("");
  const [newQuestionInputDescription, setNewQuestionInputDescription] = useState("");
  const [newQuestionOutputDescription, setNewQuestionOutputDescription] = useState("");
  const [newQuestionMarks, setNewQuestionMarks] = useState(10);
  const [newQuestionTimeLimit, setNewQuestionTimeLimit] = useState(60);
  const [newQuestionMemoryLimit, setNewQuestionMemoryLimit] = useState(256000);
  const [newQuestionExecutionLimit, setNewQuestionExecutionLimit] = useState(2);
  const [newQuestionLanguages, setNewQuestionLanguages] = useState<string[]>([
    "c", "cpp", "java", "python", "javascript"
  ]);
  const [newQuestionTestCases, setNewQuestionTestCases] = useState<AdminTestCaseDraft[]>([
    { input: "", expectedOutput: "", isHidden: false, marks: 10 }
  ]);

  const [creatingExam, setCreatingExam] = useState(false);
  const [creatingQuestion, setCreatingQuestion] = useState(false);
  const [publishingExam, setPublishingExam] = useState(false);
  const [removingExamId, setRemovingExamId] = useState("");
  const [downloadingReport, setDownloadingReport] = useState(false);

  const q = questions[index];
  const codeKey = (questionId: string, languageId: string) => `${questionId}::${languageId}`;
  const code = q ? (codes[codeKey(q.id, language)] ?? starter[language]) : "";

  function mapDashboardExams(items: any[]): StudentExam[] {
    return items.map((item: any) => {
      let status: StudentExam["status"] = "Not Started";

      if (item.status === "In Progress") status = "In Progress";
      else if (item.status === "Completed") {
        status = (
          item.submissionReason === "violation_limit" ||
          item.submissionReason === "video_proctoring_violation_limit"
        )
          ? "Violated"
          : "Submitted";
      } else if (item.status === "Upcoming") status = "Upcoming";
      else if (item.status === "Closed") status = "Closed";
      else if (item.status === "Expired") status = "Expired";

      return {
        id: item.id,
        title: item.title,
        durationMinutes: Math.ceil(Number(item.durationSeconds || 0) / 60),
        status,
        deadlineAt: item.deadlineAt || null,
        startsAt: item.startsAt || null,
        endsAt: item.endsAt || null,
        violationCount: Number(item.violationCount || 0),
        createdAt: item.createdAt || null,
        startedAt: item.startedAt || null,
        submittedAt: item.submittedAt || null,
        sortAt: item.submittedAt || item.startedAt || null
      };
    });
  }

  async function refreshStudentDashboard() {
    // Show a loading message only for the initial load. Background refreshes
    // should not make the dashboard flicker every few seconds.
    if (!dashboardLoaded) setDashboardLoading(true);

    try {
      const response = await api.get("/api/student/dashboard");
      setStudentExams(mapDashboardExams(response.data.exams || []));
      setDashboardError("");
      setDashboardLoaded(true);
    } catch (error: any) {
      setDashboardError(
        error?.response?.data?.error ||
        "Could not load examinations. Please check your connection and try again."
      );
      setDashboardLoaded(true);
      throw error;
    } finally {
      setDashboardLoading(false);
    }
  }

  // Restore the authenticated session and dashboard after a page refresh.
  // A student is restored with the long-lived student token, not the temporary
  // exam-session token, so an in-progress exam can be resumed from the dashboard.
  useEffect(() => {
    if (!token || !role) return;

    const restoreSession = async () => {
      try {
        if (role === "student") {
          if (!studentToken) {
            throw { response: { status: 401, data: { error: "Student login session is missing." } } };
          }
          setAuthToken(studentToken);
          setToken(studentToken);
          await refreshStudentDashboard();
        } else {
          setToken(token);
          // The server is authoritative for the administrator's current role.
          const profile = await api.get("/api/admin/me");
          const currentRole = profile.data?.admin?.role;
          if (currentRole !== "super_admin" && currentRole !== "admin") {
            throw { response: { status: 403, data: { error: "Administrator role could not be verified." } } };
          }
          setAdminRole(currentRole);
          localStorage.setItem("exam_admin_role", currentRole);
          const response = await api.get("/api/admin/exams");
          setAdminExams(response.data.exams || []);
          if (currentRole === "super_admin") await loadManagedAdmins();
        }
      } catch (error: any) {
        const status = error?.response?.status;
        if (status === 401 || status === 403) {
          localStorage.removeItem("exam_auth_role");
          localStorage.removeItem("exam_auth_token");
          localStorage.removeItem("exam_admin_role");
          setAdminRole("");
          setToken("");
          setAuthToken("");
          setStudentToken("");
          setRole("");
          setMessage("Your login session has expired. Please log in again.");
        } else if (role === "student") {
          setDashboardError(
            error?.response?.data?.error ||
            "Could not restore your session. Please check your connection and refresh."
          );
          setDashboardLoaded(true);
          setDashboardLoading(false);
        } else {
          setMessage(error?.response?.data?.error || "Could not restore your session. Please check your connection and refresh.");
        }
      }
    };

    void restoreSession();
    // Run once on initial page load using the session restored from localStorage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ===================================================
  // STUDENT OTP
  // ===================================================

  async function requestOtp() {
    if (!studentName.trim() || !course || !passingYear || !section || !roll.trim() || !email.trim()) {
      setMessage("Please complete all student login fields.");
      return;
    }

    try {
      // The backend validates that both the roll number and email match
      // the student's registered account before sending a login OTP.
      await api.post("/api/auth/request-otp", {
        studentName: studentName.trim(),
        course,
        passingYear: Number(passingYear),
        section,
        rollNumber: roll.trim(),
        email: email.trim()
      });

      setOtpSent(true);
      setOtp("");
      setMessage("OTP sent to your email.");

    } catch (e: any) {
      setMessage(
        e.response?.data?.error || "Could not send OTP."
      );
    }
  }

  async function requestRegistrationOtp() {
    if (!registrationName.trim() || !registrationRoll.trim() || !registrationEmail.trim()) {
      setMessage("Enter your full name, roll number and email address.");
      return;
    }

    try {
      await api.post("/api/auth/register/request-otp", {
        studentName: registrationName.trim(),
        rollNumber: registrationRoll.trim(),
        email: registrationEmail.trim()
      });
      setRegistrationOtpSent(true);
      setRegistrationOtp("");
      setMessage("Registration OTP sent. Check your email. The OTP expires in 5 minutes.");
    } catch (error: any) {
      setMessage(error.response?.data?.error || "Could not send registration OTP.");
    }
  }

  async function verifyRegistrationOtp() {
    if (!/^\d{6}$/.test(registrationOtp.trim())) {
      setMessage("Enter the six-digit registration OTP.");
      return;
    }

    try {
      const response = await api.post("/api/auth/register/verify-otp", {
        studentName: registrationName.trim(),
        rollNumber: registrationRoll.trim(),
        email: registrationEmail.trim(),
        otp: registrationOtp.trim()
      });
      setRoll(registrationRoll.trim());
      setEmail(registrationEmail.trim());
      setRegistrationOtp("");
      setRegistrationOtpSent(false);
      setAuthPage("login");
      setLoginMode("student");
      setOtpSent(false);
      setOtp("");
      setMessage(response.data.message || "Registration successful. You can now log in.");
    } catch (error: any) {
      setMessage(error.response?.data?.error || "Registration verification failed.");
    }
  }

  async function verifyOtp() {
    try {
      const response = await api.post(
        "/api/auth/verify-otp",
        {
          rollNumber: roll.trim(),
          email: email.trim(),
          otp: otp.trim()
        }
      );

      localStorage.setItem("exam_auth_role", "student");
      localStorage.setItem("exam_auth_token", response.data.token);
      setAuthToken(response.data.token);
      setStudentToken(response.data.token);
      setToken(response.data.token);
      setRole("student");
      setResultData(null);
      setDashboardLoaded(false);
      setDashboardLoading(true);
      setDashboardError("");

      setActiveExamId("");
      setActiveExamTitle("");
      setQuestions([]);
      setExamStarted(false);
      setSubmitted(false);

      await refreshStudentDashboard();
      setMessage("Login successful. Select an examination.");

    } catch (e: any) {
      setMessage(
        e.response?.data?.error || "OTP verification failed."
      );
    }
  }

  // ===================================================
  // REFRESH STUDENT DASHBOARD
  // This refreshes the list after an admin republishes.
  // ===================================================

  useEffect(() => {
    if (role !== "student" || activeExamId) {
      return;
    }

    const refreshExams = async () => {
      try {
        await refreshStudentDashboard();
      } catch {
        // Keep the dashboard visible if a refresh temporarily fails.
      }
    };

    const timer = window.setInterval(
      () => void refreshExams(),
      10000
    );

    return () => window.clearInterval(timer);
  }, [role, activeExamId, studentToken]);

  // Keep logged-in students inside the examination application when they
  // press the browser Back or Forward buttons. This guard is removed on logout.
  useEffect(() => {
    if (role !== "student" || !token) {
      return;
    }

    const keepStudentInApp = () => {
      window.history.pushState(
        { studentExamNavigationGuard: true },
        "",
        window.location.href
      );
    };

    // Add a protected history entry and restore it whenever Back is pressed.
    keepStudentInApp();
    window.addEventListener("popstate", keepStudentInApp);

    return () => {
      window.removeEventListener("popstate", keepStudentInApp);
    };
  }, [role, token]);

  // ===================================================
  // START OR RESUME STUDENT EXAMINATION
  // ===================================================

  async function startStudentExam(exam: StudentExam) {
    try {
      // Step 1: Ask for camera permission on the first click. Browser camera
      // permission prompts can interrupt fullscreen activation, so do not try
      // to enter fullscreen in the same click that opens this prompt.
      const existingStream = cameraStreamRef.current;
      const cameraTrack = existingStream?.getVideoTracks()[0];

      if (!existingStream || !cameraTrack || cameraTrack.readyState !== "live") {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("This browser does not support camera access. Use an updated browser over HTTPS.");
        }

        setMessage("Please allow camera access. After the camera is enabled, click the examination button once more to enter fullscreen and start.");
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: "user",
            width: { ideal: 640 },
            height: { ideal: 480 },
            frameRate: { ideal: 10, max: 15 }
          },
          audio: false
        });

        cameraStreamRef.current = stream;
        setCameraReady(true);
        setMessage("Camera access granted. Now click the examination button again to enter fullscreen and start the test.");
        return;
      }

      // Step 2: This is a separate, fresh button click after camera permission
      // has been granted. Request fullscreen before any await/API operation.
      if (!document.fullscreenElement) {
        if (!document.documentElement.requestFullscreen) {
          throw new Error("Fullscreen is not supported by this browser.");
        }
        await document.documentElement.requestFullscreen();
      }

      if (!document.fullscreenElement) {
        throw new Error("Fullscreen was not enabled. Please click the examination button again and allow fullscreen.");
      }

      setMessage("Starting examination...");

      const started = await api.post(
        `/api/student/exams/${exam.id}/start`,
        { email: email.trim() }
      );

      // Replace the student login token with the exam-session token.
      setAuthToken(started.data.token);
      setToken(started.data.token);

      setActiveExamId(exam.id);
      setActiveExamTitle(exam.title);
      setDeadline(started.data.deadlineAt);
      setCameraCaptureIntervalSeconds(
        Math.max(10, Number(started.data.captureIntervalSeconds || 30))
      );

      const questionResponse = await api.get(
        `/api/exam/${exam.id}/questions`
      );

      setQuestions(questionResponse.data.questions || []);
      setIndex(0);
      setCodes({});
      setSubmitted(false);
      submissionInProgressRef.current = false;
      setExamStarted(true);
      setMessage(`Examination started. Camera proctoring is active; snapshots are saved every ${Math.max(10, Number(started.data.captureIntervalSeconds || 30))} seconds.`);

    } catch (e: any) {
      setExamStarted(false);
      setMessage(
        e.response?.data?.error || e.message ||
        "Could not start examination. Please allow camera access and fullscreen."
      );

      // Keep an already-authorized camera stream so the student can retry
      // the fullscreen/start click without being asked for camera permission again.
      if (!cameraStreamRef.current) {
        setCameraReady(false);
      }

      if (document.fullscreenElement && !examStarted) {
        await document.exitFullscreen().catch(() => {});
      }
    }
  }

  async function captureWebcamSnapshot() {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || !video.videoWidth || cameraCaptureBusyRef.current) return;

    cameraCaptureBusyRef.current = true;
    try {
      const maxWidth = 640;
      const scale = Math.min(1, maxWidth / video.videoWidth);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not prepare the camera image.");
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.55);
      const imageData = dataUrl.substring(dataUrl.indexOf(",") + 1);

      await api.post("/api/exam/capture-metadata", {
        imageData,
        mimeType: "image/jpeg",
        width: canvas.width,
        height: canvas.height
      });
    } catch (error: any) {
      setMessage(error.response?.data?.error || "A camera snapshot could not be saved. Please check your connection.");
    } finally {
      cameraCaptureBusyRef.current = false;
    }
  }

  function stopCameraMonitoring() {
    if (cameraCaptureTimerRef.current !== null) {
      window.clearInterval(cameraCaptureTimerRef.current);
      cameraCaptureTimerRef.current = null;
    }
    cameraStreamRef.current?.getTracks().forEach(track => track.stop());
    cameraStreamRef.current = null;
    setCameraReady(false);
  }

  // Attach the authorized camera stream to the visible preview, save the first
  // snapshot, and then continue capturing at the interval configured for the exam.
  useEffect(() => {
    if (role !== "student" || !examStarted || submitted) return;
    const video = videoRef.current;
    const stream = cameraStreamRef.current;
    if (!video || !stream) return;

    video.srcObject = stream;
    const track = stream.getVideoTracks()[0];
    const onCameraEnded = () => {
      setCameraReady(false);
      if (cameraCaptureTimerRef.current !== null) {
        window.clearInterval(cameraCaptureTimerRef.current);
        cameraCaptureTimerRef.current = null;
      }
      video.srcObject = null;
      void reportViolation("camera_disconnected");
    };
    track?.addEventListener("ended", onCameraEnded);

    let cancelled = false;
    const beginCapture = async () => {
      try {
        await video.play();
        if (video.readyState < 2) {
          await new Promise<void>(resolve => {
            video.addEventListener("loadeddata", () => resolve(), { once: true });
          });
        }
        if (cancelled) return;
        await captureWebcamSnapshot();
        if (cancelled) return;
        cameraCaptureTimerRef.current = window.setInterval(() => {
          void captureWebcamSnapshot();
        }, cameraCaptureIntervalSeconds * 1000);
      } catch {
        if (!cancelled) void reportViolation("camera_capture_unavailable");
      }
    };

    void beginCapture();

    return () => {
      cancelled = true;
      track?.removeEventListener("ended", onCameraEnded);
      if (cameraCaptureTimerRef.current !== null) {
        window.clearInterval(cameraCaptureTimerRef.current);
        cameraCaptureTimerRef.current = null;
      }
      video.srcObject = null;
    };
  }, [role, examStarted, submitted, token, cameraCaptureIntervalSeconds]);

  // ===================================================
  // AI CAMERA PROCTORING (FACE / HEAD / OBSTRUCTION)
  // ===================================================

  async function recordProctoringEvent(
    eventType: string,
    severity: "warning" | "review",
    details: Record<string, unknown> = {}
  ) {
    const now = Date.now();
    const lastSent = proctoringEventCooldownRef.current[eventType] || 0;
    // Avoid flooding the database with repeated detections of the same event.
    if (now - lastSent < 60000) return;
    proctoringEventCooldownRef.current[eventType] = now;

    try {
      const response = await api.post("/api/exam/proctoring-event", {
        eventType,
        severity,
        details
      });
      const result = response.data || {};

      if (result.duplicate) return;

      if (result.shouldSubmit) {
        setMessage(
          `Video-proctoring violation limit reached (${result.violationCount}/${result.maxViolations}). Your examination is being submitted automatically.`
        );
        await submit("video_proctoring_violation_limit");
        return;
      }

      if (result.isViolation) {
        setMessage(
          `Repeated video-proctoring alert recorded as violation (${result.violationCount}/${result.maxViolations}).`
        );
      } else if (result.firstWarning) {
        setMessage(
          "Video-proctoring warning: suspicious activity was detected. A repeated qualifying alert may count as a violation."
        );
      }
      // Technical/model failures and suspected camera obstruction are logged
      // for review only and never count toward the violation limit.
    } catch (error: any) {
      console.warn("Could not save camera proctoring event:", error?.response?.data?.error || error);
    }
  }

  useEffect(() => {
    if (role !== "student" || !examStarted || submitted) return;
    const video = videoRef.current;
    if (!video) return;

    let cancelled = false;
    let landmarker: FaceLandmarker | null = null;
    let lastDetectionAt = 0;

    const detectFrame = () => {
      if (cancelled || !landmarker || video.readyState < 2 || !video.videoWidth) return;
      const now = Date.now();
      if (now - lastDetectionAt < 1800) return;
      lastDetectionAt = now;

      try {
        const result = landmarker.detectForVideo(video, now);
        const faces = result.faceLandmarks || [];
        const count = faces.length;
        setDetectedFaceCount(previous => previous === count ? previous : count);

        if (count === 0) {
          if (faceAbsentSinceRef.current === null) faceAbsentSinceRef.current = now;
          if (now - faceAbsentSinceRef.current >= 15000) {
            void recordProctoringEvent("face_absent_15_seconds", "warning", {
              durationSeconds: Math.round((now - faceAbsentSinceRef.current) / 1000)
            });
          }
        } else {
          faceAbsentSinceRef.current = null;
        }

        if (count > 1) {
          if (multipleFacesSinceRef.current === null) multipleFacesSinceRef.current = now;
          if (now - multipleFacesSinceRef.current >= 3000) {
            void recordProctoringEvent("multiple_faces_detected", "review", { faceCount: count });
          }
        } else {
          multipleFacesSinceRef.current = null;
        }

        // Approximate horizontal head direction from nose position relative to
        // the eye corners. This is a coarse alert, not a reliable gaze tracker.
        if (count === 1) {
          const points = faces[0];
          const nose = points[1];
          const leftEye = points[33];
          const rightEye = points[263];
          if (nose && leftEye && rightEye) {
            const eyeWidth = Math.abs(rightEye.x - leftEye.x);
            const noseRatio = eyeWidth > 0 ? (nose.x - Math.min(leftEye.x, rightEye.x)) / eyeWidth : 0.5;
            const eyeLineY = (leftEye.y + rightEye.y) / 2;
            const pitchRatio = eyeWidth > 0 ? (nose.y - eyeLineY) / eyeWidth : 0.55;
            let headDirection = "";
            if (noseRatio < 0.34) headDirection = "left";
            else if (noseRatio > 0.66) headDirection = "right";
            else if (pitchRatio > 0.82) headDirection = "down";
            else if (pitchRatio < 0.30) headDirection = "up";
            if (headDirection) {
              if (lookingAwaySinceRef.current === null) lookingAwaySinceRef.current = now;
              if (now - lookingAwaySinceRef.current >= 10000) {
                void recordProctoringEvent("head_direction_away_10_seconds", "warning", {
                  direction: headDirection,
                  durationSeconds: Math.round((now - lookingAwaySinceRef.current) / 1000)
                });
              }
            } else {
              lookingAwaySinceRef.current = null;
            }
          }
        } else {
          lookingAwaySinceRef.current = null;
        }

        // Conservative black/near-black frame check. A dark room can also
        // trigger it, so this is logged as a warning for human review only.
        if (count === 0 && video.videoWidth && video.videoHeight) {
          const canvas = document.createElement("canvas");
          canvas.width = 24;
          canvas.height = 18;
          const context = canvas.getContext("2d", { willReadFrequently: true });
          if (context) {
            context.drawImage(video, 0, 0, canvas.width, canvas.height);
            const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
            let total = 0;
            let totalSquared = 0;
            const samples = pixels.length / 4;
            for (let i = 0; i < pixels.length; i += 4) {
              const luminance = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
              total += luminance;
              totalSquared += luminance * luminance;
            }
            const average = total / samples;
            const variance = Math.max(0, totalSquared / samples - average * average);
            if (average < 8 && variance < 5) {
              if (cameraObstructedSinceRef.current === null) cameraObstructedSinceRef.current = now;
              if (now - cameraObstructedSinceRef.current >= 10000) {
                void recordProctoringEvent("camera_obstruction_suspected", "warning", {
                  averageBrightness: Number(average.toFixed(2)),
                  frameVariance: Number(variance.toFixed(2))
                });
              }
            } else {
              cameraObstructedSinceRef.current = null;
            }
          }
        } else if (count > 0) {
          cameraObstructedSinceRef.current = null;
        }
      } catch (error) {
        console.warn("Face detection frame failed:", error);
      }
    };

    const initializeDetector = async () => {
      setFaceDetectionStatus("Loading face detection model...");
      try {
        const vision = await FilesetResolver.forVisionTasks(
          "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
        );
        const options = {
          baseOptions: {
            modelAssetPath: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
            delegate: "GPU" as const
          },
          runningMode: "VIDEO" as const,
          numFaces: 3,
          outputFaceBlendshapes: false,
          outputFacialTransformationMatrixes: false
        };
        try {
          landmarker = await FaceLandmarker.createFromOptions(vision, options);
        } catch {
          // CPU fallback for devices/browsers without a supported GPU delegate.
          landmarker = await FaceLandmarker.createFromOptions(vision, {
            ...options,
            baseOptions: { modelAssetPath: options.baseOptions.modelAssetPath, delegate: "CPU" }
          });
        }
        if (cancelled) {
          landmarker.close();
          landmarker = null;
          return;
        }
        faceLandmarkerRef.current = landmarker;
        setFaceDetectionStatus("Active");
        faceDetectionTimerRef.current = window.setInterval(detectFrame, 500);
      } catch (error) {
        console.error("Could not initialize MediaPipe face detection:", error);
        setFaceDetectionStatus("Unavailable");
        void recordProctoringEvent("face_detection_unavailable", "warning", {
          reason: "The browser could not load the face detection model."
        });
      }
    };

    void initializeDetector();
    return () => {
      cancelled = true;
      if (faceDetectionTimerRef.current !== null) {
        window.clearInterval(faceDetectionTimerRef.current);
        faceDetectionTimerRef.current = null;
      }
      if (faceLandmarkerRef.current === landmarker) faceLandmarkerRef.current = null;
      landmarker?.close();
      landmarker = null;
      faceAbsentSinceRef.current = null;
      multipleFacesSinceRef.current = null;
      lookingAwaySinceRef.current = null;
      cameraObstructedSinceRef.current = null;
      setDetectedFaceCount(0);
      setFaceDetectionStatus("Not started");
    };
  }, [role, examStarted, submitted, token]);

  // ===================================================
  // LOAD A PREVIOUSLY SUBMITTED RESULT
  // ===================================================

  async function viewExamResult(exam: StudentExam) {
    try {
      if (studentToken) {
        setAuthToken(studentToken);
        setToken(studentToken);
      }

      setMessage("Loading examination result...");
      const response = await api.get(`/api/results/exams/${exam.id}`);
      setResultData(response.data as ExamResult);
      setActiveExamId(exam.id);
      setActiveExamTitle(exam.title);
      setExamStarted(false);
      setSubmitted(true);
      setMessage("");
    } catch (e: any) {
      setMessage(
        e.response?.data?.error ||
        "Could not load examination result."
      );
    }
  }

  async function backToStudentDashboard() {
    stopCameraMonitoring();
    const savedToken = studentToken;
    if (savedToken) {
      setAuthToken(savedToken);
      setToken(savedToken);
    }

    setResultData(null);
    setActiveExamId("");
    setActiveExamTitle("");
    setSubmitted(false);
    setExamStarted(false);
    setQuestions([]);
    setMessage("");

    try {
      await refreshStudentDashboard();
    } catch (e: any) {
      setMessage(e.response?.data?.error || "Could not refresh dashboard.");
    }
  }

  // Download a CSV report of all submitted attempts for the selected exam.
  async function downloadSubmissionReport(examId = reportExamId || adminExamId) {
    if (!examId) {
      setMessage("Select an examination first.");
      return;
    }

    setDownloadingReport(true);
    try {
      const response = await api.get(
        `/api/admin/exams/${examId}/submission-report`
      );
      const rows = response.data.students || [];
      if (!rows.length) {
        setMessage("No submitted student records are available for this examination yet.");
        return;
      }

      const columns = [
        ["Student Name", "student_name"],
        ["Course", "course"],
        ["Passing Year", "passing_year"],
        ["Section", "section"],
        ["Roll Number", "roll_number"],
        ["Email ID", "email"],
        ["Examination", "exam_title"],
        ["Status", "status"],
        ["Submission Reason", "submission_reason"],
        ["Started At", "started_at"],
        ["Submitted At", "submitted_at"],
        ["Marks Obtained", "marks_obtained"],
        ["Total Marks", "total_marks"]
      ] as const;

      const escapeCsv = (value: unknown) => {
        const text = value === null || value === undefined ? "" : String(value);
        return `"${text.replace(/"/g, '""')}"`;
      };
      const csv = [
        columns.map(([heading]) => escapeCsv(heading)).join(","),
        ...rows.map((row: Record<string, unknown>) =>
          columns.map(([, key]) => escapeCsv(row[key])).join(",")
        )
      ].join("\r\n");

      const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const examTitle = String(rows[0].exam_title || "examination")
        .replace(/[^a-z0-9-_]+/gi, "_");
      link.href = url;
      link.download = `${examTitle}_student_submission_report.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setMessage(`Downloaded report containing ${rows.length} submitted student record(s).`);
    } catch (e: any) {
      setMessage(e.response?.data?.error || "Could not download the submission report.");
    } finally {
      setDownloadingReport(false);
    }
  }

  // Download one combined CSV report covering submitted attempts in every examination.
  async function downloadBulkSubmissionReport() {
    setDownloadingReport(true);
    try {
      const response = await api.get("/api/admin/submission-report/all");
      const rows = response.data.students || [];
      if (!rows.length) {
        setMessage("No submitted student records are available across examinations yet.");
        return;
      }

      const columns = [
        ["Student Name", "student_name"],
        ["Course", "course"],
        ["Passing Year", "passing_year"],
        ["Section", "section"],
        ["Roll Number", "roll_number"],
        ["Email ID", "email"],
        ["Examination", "exam_title"],
        ["Status", "status"],
        ["Submission Reason", "submission_reason"],
        ["Started At", "started_at"],
        ["Submitted At", "submitted_at"],
        ["Marks Obtained", "marks_obtained"],
        ["Total Marks", "total_marks"]
      ] as const;
      const escapeCsv = (value: unknown) => {
        const text = value === null || value === undefined ? "" : String(value);
        return `"${text.replace(/"/g, '""')}"`;
      };
      const csv = [
        columns.map(([heading]) => escapeCsv(heading)).join(","),
        ...rows.map((row: Record<string, unknown>) =>
          columns.map(([, key]) => escapeCsv(row[key])).join(",")
        )
      ].join("\r\n");
      const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "all_examinations_student_submission_report.csv";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setMessage(`Downloaded combined report containing ${rows.length} submitted student record(s) across all examinations.`);
    } catch (e: any) {
      setMessage(e.response?.data?.error || "Could not download the combined submission report.");
    } finally {
      setDownloadingReport(false);
    }
  }

  // ===================================================
  // SUPER ADMIN: ADMINISTRATOR MANAGEMENT
  // ===================================================

  async function loadManagedAdmins() {
    setAdminListLoading(true);
    try {
      const response = await api.get("/api/admin/admins");
      setManagedAdmins(response.data.admins || []);
    } catch (error: any) {
      setMessage(error.response?.data?.error || "Could not load administrator accounts.");
    } finally {
      setAdminListLoading(false);
    }
  }

  function beginAdminEdit(admin: (typeof managedAdmins)[number]) {
    setAdminFormId(admin.id);
    setAdminFormName(admin.displayName);
    setAdminFormEmail(admin.email);
    setAdminFormRole(admin.role);
    setAdminFormPassword("");
  }

  function resetAdminForm() {
    setAdminFormId("");
    setAdminFormName("");
    setAdminFormEmail("");
    setAdminFormPassword("");
    setAdminFormRole("admin");
  }

  async function saveManagedAdmin() {
    if (!adminFormName.trim() || !adminFormEmail.trim() || (!adminFormId && adminFormPassword.length < 8)) {
      setMessage("Enter the administrator name, valid email and a password of at least 8 characters for a new account.");
      return;
    }
    setAdminSaving(true);
    try {
      const payload: any = {
        displayName: adminFormName.trim(), email: adminFormEmail.trim(), role: adminFormRole
      };
      if (adminFormPassword) payload.password = adminFormPassword;
      if (adminFormId) {
        await api.put(`/api/admin/admins/${adminFormId}`, payload);
        setMessage("Administrator account updated successfully.");
      } else {
        payload.password = adminFormPassword;
        await api.post("/api/admin/admins", payload);
        setMessage("Administrator account created successfully.");
      }
      resetAdminForm();
      await loadManagedAdmins();
    } catch (error: any) {
      setMessage(error.response?.data?.error || "Could not save administrator account.");
    } finally {
      setAdminSaving(false);
    }
  }

  async function changeManagedAdminStatus(admin: (typeof managedAdmins)[number]) {
    try {
      await api.patch(`/api/admin/admins/${admin.id}/status`, { isActive: !admin.isActive });
      setMessage(`Administrator ${admin.isActive ? "deactivated" : "activated"} successfully.`);
      await loadManagedAdmins();
    } catch (error: any) {
      setMessage(error.response?.data?.error || "Could not change administrator status.");
    }
  }

  async function deleteManagedAdmin(admin: (typeof managedAdmins)[number]) {
    if (!window.confirm(`Permanently delete administrator ${admin.email}?`)) return;
    try {
      await api.delete(`/api/admin/admins/${admin.id}`);
      setMessage("Administrator deleted successfully.");
      if (adminFormId === admin.id) resetAdminForm();
      await loadManagedAdmins();
    } catch (error: any) {
      setMessage(error.response?.data?.error || "Could not delete administrator.");
    }
  }

  // ===================================================
  // ADMIN LOGIN
  // ===================================================

  async function adminLogin() {
    try {
      const response = await api.post(
        "/api/admin/login",
        {
          email: adminEmail,
          password: adminPassword
        }
      );

      localStorage.setItem("exam_auth_role", "admin");
      localStorage.setItem("exam_auth_token", response.data.token);
      setAuthToken(response.data.token);
      setStudentToken("");
      setToken(response.data.token);
      setRole("admin");

      const profile = await api.get("/api/admin/me");
      const currentRole = profile.data?.admin?.role;
      if (currentRole !== "super_admin" && currentRole !== "admin") {
        throw new Error("The server returned an invalid administrator role.");
      }
      setAdminRole(currentRole);
      localStorage.setItem("exam_admin_role", currentRole);
      const exams = await api.get("/api/admin/exams");
      setAdminExams(exams.data.exams || []);
      if (currentRole === "super_admin") await loadManagedAdmins();
      setMessage("Administrator login successful. Select an examination to test.");

    } catch (e: any) {
      setMessage(
        e.response?.data?.error || "Administrator login failed."
      );
    }
  }

  // ===================================================
  // ADMIN REMOVE EXAMINATION
  // ===================================================

  async function removeAdminExam(exam: Exam) {
    const confirmed = window.confirm(
      `Permanently remove "${exam.title}"? This will also delete its questions, test cases, student sessions, submissions, violations, webcam captures and admin drafts. This action cannot be undone.`
    );
    if (!confirmed) return;

    setRemovingExamId(exam.id);
    try {
      const response = await api.delete(`/api/admin/exams/${exam.id}`);
      const refreshed = await api.get("/api/admin/exams");
      setAdminExams(refreshed.data.exams || []);

      if (adminExamId === exam.id) {
        setAdminExamId("");
        setQuestions([]);
        setIndex(0);
        setCodes({});
      }
      if (reportExamId === exam.id) setReportExamId("");

      setMessage(response.data.message || "Examination removed successfully.");
    } catch (error: any) {
      setMessage(error.response?.data?.error || "Could not remove the examination.");
    } finally {
      setRemovingExamId("");
    }
  }

  // ===================================================
  // ADMIN CREATE EXAMINATION
  // ===================================================

  async function createAdminExam() {
    if (newExamTitle.trim().length < 3) {
      setMessage("Examination title must contain at least 3 characters.");
      return;
    }

    if (!newExamDate || !newExamStartTime || !newExamEndTime) {
      setMessage("Please set the examination date, start time and end time.");
      return;
    }

    const startsAt = new Date(`${newExamDate}T${newExamStartTime}`);
    const endsAt = new Date(`${newExamDate}T${newExamEndTime}`);
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt <= startsAt) {
      setMessage("End time must be later than the start time on the selected date.");
      return;
    }

    setCreatingExam(true);

    try {
      const created = await api.post("/api/admin/exams", {
        title: newExamTitle.trim(),
        durationMinutes: Number(newExamDuration),
        maxViolations: Number(newExamViolations),
        captureIntervalSeconds: 30,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        isPublished: newExamPublished
      });

      const exams = await api.get("/api/admin/exams");

      setAdminExams(exams.data.exams);
      setNewExamTitle("");
      setNewExamDuration(60);
      setNewExamDate("");
      setNewExamStartTime("");
      setNewExamEndTime("");
      setNewExamViolations(1);
      setNewExamPublished(false);

      setMessage(
        created.data.message || "Examination created."
      );

      await loadAdminExam(created.data.exam.id);

    } catch (e: any) {
      setMessage(
        e.response?.data?.error || "Could not create examination."
      );
    } finally {
      setCreatingExam(false);
    }
  }

  // ===================================================
  // ADMIN CREATE PROBLEM STATEMENT
  // ===================================================

  async function createAdminQuestion() {
    if (!adminExamId) {
      setMessage("Select or create an examination first.");
      return;
    }

    if (!newQuestionTitle.trim() || !newQuestionProblem.trim()) {
      setMessage("Enter both the problem title and problem statement.");
      return;
    }

    if (newQuestionLanguages.length === 0) {
      setMessage("Select at least one programming language.");
      return;
    }

    if (newQuestionTestCases.length === 0) {
      setMessage("Add at least one test case.");
      return;
    }

    if (newQuestionTestCases.some(testCase => !testCase.expectedOutput.trim())) {
      setMessage("Enter expected output for every test case.");
      return;
    }

    const totalCaseMarks = newQuestionTestCases.reduce(
      (total, testCase) => total + Number(testCase.marks || 0),
      0
    );
    if (totalCaseMarks <= 0) {
      setMessage("The total marks of test cases must be greater than zero.");
      return;
    }

    setCreatingQuestion(true);
    try {
      const response = await api.post(
        `/api/admin/exams/${adminExamId}/questions`,
        {
          title: newQuestionTitle.trim(),
          problemStatement: newQuestionProblem.trim(),
          inputDescription: newQuestionInputDescription,
          outputDescription: newQuestionOutputDescription,
          marks: Number(newQuestionMarks),
          timeLimitSeconds: Number(newQuestionTimeLimit),
          memoryLimitKb: Number(newQuestionMemoryLimit),
          executionTimeLimitSeconds: Number(newQuestionExecutionLimit),
          allowedLanguages: newQuestionLanguages,
          testCases: newQuestionTestCases.map(testCase => ({
            input: testCase.input,
            expectedOutput: testCase.expectedOutput,
            isHidden: testCase.isHidden,
            marks: Number(testCase.marks)
          }))
        }
      );

      setNewQuestionTitle("");
      setNewQuestionProblem("");
      setNewQuestionInputDescription("");
      setNewQuestionOutputDescription("");
      setNewQuestionMarks(10);
      setNewQuestionTimeLimit(60);
      setNewQuestionMemoryLimit(256000);
      setNewQuestionExecutionLimit(2);
      setNewQuestionLanguages(["c", "cpp", "java", "python", "javascript"]);
      setNewQuestionTestCases([
        { input: "", expectedOutput: "", isHidden: false, marks: 10 }
      ]);

      const refreshed = await api.get(`/api/admin/exams/${adminExamId}/questions`);
      setQuestions(refreshed.data.questions || []);
      setIndex(Math.max(0, (refreshed.data.questions || []).length - 1));
      setCodes({});
      setMessage(response.data.message || "Problem statement created successfully.");
    } catch (e: any) {
      const details = e.response?.data?.details;
      const detailMessage = details
        ? Object.values(details).flat().filter(Boolean).join(" ")
        : "";
      setMessage(
        e.response?.data?.error || detailMessage ||
        "Could not create problem statement. Check the backend terminal."
      );
    } finally {
      setCreatingQuestion(false);
    }
  }

  // ===================================================
  // ADMIN LOAD EXAM
  // ===================================================

  function setRepublishScheduleFromExam(examId: string) {
    const selectedExam = adminExams.find(exam => exam.id === examId);
    if (!selectedExam) {
      setRepublishStartDate("");
      setRepublishEndDate("");
      setRepublishStartTime("");
      setRepublishEndTime("");
      return;
    }

    const toLocalParts = (value?: string | null) => {
      if (!value) return { date: "", time: "" };
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return { date: "", time: "" };
      const pad = (part: number) => String(part).padStart(2, "0");
      return {
        date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
        time: `${pad(date.getHours())}:${pad(date.getMinutes())}`
      };
    };

    const start = toLocalParts(selectedExam.starts_at);
    const end = toLocalParts(selectedExam.ends_at);
    setRepublishStartDate(start.date);
    setRepublishEndDate(end.date);
    setRepublishStartTime(start.time);
    setRepublishEndTime(end.time);
  }

  async function loadAdminExam(id: string) {
    setAdminExamId(id);
    setRepublishScheduleFromExam(id);
    setQuestions([]);
    setIndex(0);
    setCodes({});

    if (!id) return;

    try {
      const response = await api.get(
        `/api/admin/exams/${id}/questions`
      );

      setQuestions(response.data.questions);

      if (response.data.questions[0]) {
        await loadAdminDraft(
          id,
          response.data.questions[0]
        );
      }

      setMessage(
        `Loaded ${response.data.questions.length} questions. Admin Testing Mode has no timer or camera requirement.`
      );

    } catch (e: any) {
      setMessage(
        e.response?.data?.error || "Could not load questions."
      );
    }
  }

  // ===================================================
  // ADMIN PUBLISH / REPUBLISH
  // ===================================================

  async function publishAdminExam() {
    if (!adminExamId) return;

    if (!republishStartDate || !republishStartTime || !republishEndDate || !republishEndTime) {
      setMessage("Set the new examination date, start time and end time before publishing.");
      return;
    }

    const startsAt = new Date(`${republishStartDate}T${republishStartTime}`);
    const endsAt = new Date(`${republishEndDate}T${republishEndTime}`);
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt <= startsAt) {
      setMessage("The new end date/time must be later than the new start date/time.");
      return;
    }

    setPublishingExam(true);

    try {
      const response = await api.post(
        `/api/admin/exams/${adminExamId}/publish`,
        {
          startsAt: startsAt.toISOString(),
          endsAt: endsAt.toISOString()
        }
      );

      const exams = await api.get("/api/admin/exams");

      setAdminExams(exams.data.exams);

      setMessage(
        response.data.message ||
        "Examination published successfully."
      );

    } catch (e: any) {
      setMessage(
        e.response?.data?.error || "Could not publish examination."
      );
    } finally {
      setPublishingExam(false);
    }
  }

  // ===================================================
  // ADMIN CAMERA PROCTORING EVENT REVIEW
  // ===================================================

  async function loadProctoringEvents(examId = reportExamId || adminExamId) {
    if (!examId) {
      setMessage("Select an examination to review camera proctoring events.");
      return;
    }
    setProctoringEventsLoading(true);
    try {
      const response = await api.get(`/api/admin/exams/${examId}/proctoring-events`);
      setProctoringEvents(response.data.events || []);
      setMessage(`Loaded ${response.data.events?.length || 0} camera proctoring events.`);
    } catch (error: any) {
      setMessage(error.response?.data?.error || "Could not load camera proctoring events.");
    } finally {
      setProctoringEventsLoading(false);
    }
  }

  // ===================================================
  // ADMIN DRAFTS
  // ===================================================

  async function loadAdminDraft(
    examId: string,
    question: Question
  ) {
    try {
      const response = await api.get(
        `/api/admin/drafts/${examId}/${question.id}`
      );

      if (response.data.draft) {
        setLanguage(response.data.draft.language);

        setCodes(previous => ({
          ...previous,
          [codeKey(question.id, response.data.draft.language)]: response.data.draft.source_code
        }));
      } else {
        // Each language has its own code buffer; the editor falls back
        // to that language's starter template when no code exists yet.
      }
    } catch {
      // Keep the editor usable if no admin draft exists.
    }
  }

  // ===================================================
  // STUDENT VIOLATIONS
  // ===================================================

  async function reportViolation(type: string) {
    try {
      const response = await api.post(
        "/api/exam/violation",
        { type }
      );

      setMessage(
        `Violation recorded (${response.data.count}).`
      );

      if (response.data.shouldSubmit) {
        await submit("violation_limit");
      }
    } catch {
      // Do not crash the examination UI.
    }
  }

  // ===================================================
  // SAVE DRAFT
  // ===================================================

  async function saveDraft() {
    if (!q || !token) return;

    try {
      if (role === "admin") {
        await api.put("/api/admin/drafts", {
          examId: adminExamId,
          questionId: q.id,
          language,
          sourceCode: code
        });
      } else {
        await api.put("/api/submissions/draft", {
          questionId: q.id,
          language,
          sourceCode: code
        });
      }
    } catch (e: any) {
      setMessage(
        e.response?.data?.error || "Draft save failed."
      );
    }
  }

  // ===================================================
  // ADMIN CODE EXECUTION
  // ===================================================

  async function adminRun(custom = false) {
    if (!q || !adminExamId) return;

    try {
      await saveDraft();

      const payload: any = {
        examId: adminExamId,
        questionId: q.id,
        language,
        sourceCode: code
      };

      if (custom) {
        payload.stdin = customInput;
      }

      const response = await api.post(
        "/api/admin/code/run-samples",
        payload
      );

      setOutput(
        formatExecutionResults(response.data.results)
      );

    } catch (e: any) {
      setOutput(
        e.response?.data?.error || "Code execution failed."
      );
    }
  }

  async function adminEvaluate() {
    if (!q || !adminExamId) return;

    try {
      const response = await api.post(
        "/api/admin/code/evaluate",
        {
          examId: adminExamId,
          questionId: q.id,
          language,
          sourceCode: code
        }
      );

      setOutput(
        `Manual Evaluation\nMarks Awarded: ${response.data.marksAwarded}/${response.data.totalMarks}\n\n` +
        formatExecutionResults(response.data.results)
      );

    } catch (e: any) {
      setOutput(
        e.response?.data?.error || "Manual evaluation failed."
      );
    }
  }

  // ===================================================
  // STUDENT RUN SAMPLE TEST CASES
  // ===================================================

  async function runSamples() {
    if (!q) return;

    try {
      await saveDraft();

      const response = await api.post(
        "/api/code/run-samples",
        {
          questionId: q.id,
          language,
          sourceCode: code
        }
      );

      setOutput(
        formatExecutionResults(response.data.results)
      );

    } catch (e: any) {
      setOutput(
        e.response?.data?.error || "Run failed."
      );
    }
  }

  // ===================================================
  // SUBMIT EXAMINATION
  // ===================================================

  async function submit(reason = "manual") {
    if (submitted || submissionInProgressRef.current) return;

    submissionInProgressRef.current = true;
    setSubmitted(true);

    try {
      await saveDraft();

      await api.post(
        "/api/exam/submit",
        { reason }
      );

      stopCameraMonitoring();

      setStudentExams(previous =>
        previous.map(exam =>
          exam.id === activeExamId
            ? {
                ...exam,
                status: (
                  reason === "violation_limit" ||
                  reason === "video_proctoring_violation_limit"
                )
                  ? "Violated"
                  : "Submitted"
              }
            : exam
        )
      );

      // Submission is complete. Switch from the exam-session token back
      // to the student login token to retrieve the result securely.
      if (studentToken) {
        setAuthToken(studentToken);
        setToken(studentToken);
      }

      setExamStarted(false);
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }

      const resultResponse = await api.get(
        `/api/results/exams/${activeExamId}`
      );

      setResultData(resultResponse.data as ExamResult);
      setMessage("Examination submitted and evaluated.");

    } catch (e: any) {
      setMessage(
        e.response?.data?.error ||
        "Submission was recorded, but the result could not be loaded. Log in again to view it."
      );

      // If submission was accepted but result retrieval failed, retain the
      // student token so the dashboard can be refreshed safely.
      if (studentToken) {
        setAuthToken(studentToken);
        setToken(studentToken);
      }
      setExamStarted(false);
      setActiveExamId("");
      setActiveExamTitle("");
      try {
        await refreshStudentDashboard();
      } catch {
        // Keep the login session active; dashboard can be refreshed on retry.
      }
    }
  }

  // ===================================================
  // TIMER
  // ===================================================

  useEffect(() => {
    if (
      role !== "student" ||
      !examStarted ||
      !deadline ||
      submitted
    ) {
      return;
    }

    const tick = () => {
      const seconds = Math.max(
        0,
        Math.ceil(
          (new Date(deadline).getTime() - Date.now()) / 1000
        )
      );

      setRemaining(seconds);

      if (seconds === 0) {
        void submit("time_expired");
      }
    };

    tick();

    const timer = window.setInterval(tick, 1000);

    return () => window.clearInterval(timer);

  }, [role, examStarted, deadline, submitted]);

  // ===================================================
  // FULLSCREEN VIOLATION
  // ===================================================

  useEffect(() => {
    if (
      role !== "student" ||
      !examStarted ||
      submitted
    ) {
      return;
    }

    const onFullscreenChange = () => {
      if (!document.fullscreenElement) {
        void reportViolation("fullscreen_exit");
      }
    };

    document.addEventListener(
      "fullscreenchange",
      onFullscreenChange
    );

    return () => {
      document.removeEventListener(
        "fullscreenchange",
        onFullscreenChange
      );
    };

  }, [role, examStarted, submitted]);

  // ===================================================
  // AUTOSAVE
  // ===================================================

  useEffect(() => {
    if (
      role !== "student" ||
      !examStarted ||
      submitted
    ) {
      return;
    }

    const autosave = window.setInterval(
      () => void saveDraft(),
      15000
    );

    return () => window.clearInterval(autosave);
  }, [role, examStarted, submitted, token, index, language, code]);

  const fmt = (seconds: number) =>
    `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  // ===================================================
  // LOGOUT
  // ===================================================

  function logout() {
    stopCameraMonitoring();
    localStorage.removeItem("exam_auth_role");
    localStorage.removeItem("exam_auth_token");
    localStorage.removeItem("exam_admin_role");
    setAdminRole("");
    setManagedAdmins([]);
    resetAdminForm();
    setToken("");
    setAuthToken("");
    setStudentToken("");
    setRole("");
    setResultData(null);

    setQuestions([]);
    setStudentExams([]);
    setDashboardLoading(false);
    setDashboardLoaded(false);
    setDashboardError("");

    setActiveExamId("");
    setActiveExamTitle("");

    setExamStarted(false);
    setSubmitted(false);
    setDeadline("");

    setMessage("");
    setOutput("");
    setOtp("");
    setOtpSent(false);
  }

  // ===================================================
  // LOGIN SCREEN
  // ===================================================

  if (!token) {
    return (
      <main className="login">
        <section className="panel">
          <h1>Online Coding Examination</h1>

          <div className="toolbar">
            <button
              className={authPage === "login" && loginMode === "student" ? "" : "secondary"}
              onClick={() => {
                setAuthPage("login");
                setLoginMode("student");
                setMessage("");
              }}
            >
              Student Login
            </button>

            <button
              className={authPage === "register" ? "" : "secondary"}
              onClick={() => {
                setAuthPage("register");
                setMessage("");
              }}
            >
              Student Registration
            </button>

            <button
              className={authPage === "login" && loginMode === "admin" ? "" : "secondary"}
              onClick={() => {
                setAuthPage("login");
                setLoginMode("admin");
                setMessage("");
              }}
            >
              Admin Login
            </button>
          </div>

          {authPage === "register" ? (
            <>
              <p>Register using your full name, college roll number and email address.</p>
              <label>Full Name</label>
              <input
                value={registrationName}
                onChange={event => setRegistrationName(event.target.value)}
                placeholder="Enter your full name"
                autoComplete="name"
              />

              <label>Roll Number</label>
              <input
                value={registrationRoll}
                onChange={event => setRegistrationRoll(event.target.value)}
                placeholder="Enter your roll number"
                autoComplete="username"
              />

              <label>Email ID</label>
              <input
                type="email"
                value={registrationEmail}
                onChange={event => setRegistrationEmail(event.target.value)}
                placeholder="Enter the email address you want to register"
                autoComplete="email"
              />

              {!registrationOtpSent ? (
                <button onClick={() => void requestRegistrationOtp()}>
                  Send Registration OTP
                </button>
              ) : (
                <>
                  <label>6-digit OTP</label>
                  <input
                    value={registrationOtp}
                    onChange={event => setRegistrationOtp(event.target.value)}
                    maxLength={6}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                  />
                  <button onClick={() => void verifyRegistrationOtp()}>
                    Verify OTP & Register
                  </button>
                  <button type="button" onClick={() => void requestRegistrationOtp()}>
                    Resend Registration OTP
                  </button>
                </>
              )}
            </>
          ) : loginMode === "student" ? (
            <>
              <p>Student examination login</p>

              <label>Name</label>
              <input
                value={studentName}
                onChange={event => setStudentName(event.target.value)}
                placeholder="Enter your full name"
                autoComplete="name"
              />

              <label>Course</label>
              <select value={course} onChange={event => setCourse(event.target.value)}>
                <option value="">Select course</option>
                <option value="BCA">BCA</option>
                <option value="MCA">MCA</option>
                <option value="BTECH CSE">BTECH CSE</option>
                <option value="BTECH AIML">BTECH AIML</option>
                <option value="POLY CS">POLY CS</option>
              </select>

              <label>Passing Year</label>
              <select value={passingYear} onChange={event => setPassingYear(event.target.value)}>
                <option value="">Select passing year</option>
                {Array.from({ length: 14 }, (_, index) => 2027 + index).map(year => (
                  <option key={year} value={String(year)}>{year}</option>
                ))}
              </select>

              <label>Section</label>
              <select value={section} onChange={event => setSection(event.target.value)}>
                <option value="">Select section</option>
                <option value="A">A</option>
                <option value="B">B</option>
                <option value="C">C</option>
                <option value="None">None</option>
              </select>

              <label>Roll Number</label>
              <input
                value={roll}
                onChange={event => setRoll(event.target.value)}
                placeholder="Enter roll number"
              />

              <label>Email ID</label>
              <input
                value={email}
                onChange={event => setEmail(event.target.value)}
                placeholder="Enter your registered email address"
                type="email"
              />

              {!otpSent ? (
                <button onClick={() => void requestOtp()}>
                  Send OTP
                </button>
              ) : (
                <>
                  <label>6-digit OTP</label>
                  <input
                    value={otp}
                    onChange={event => setOtp(event.target.value)}
                    maxLength={6}
                  />

                  <button onClick={() => void verifyOtp()}>
                    Verify OTP
                  </button>
                  <button type="button" onClick={() => void requestOtp()}>
                    Resend OTP
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <p>
                Administrator access only. Use the admin account configured by your system administrator.
              </p>

              <label>Admin Email</label>
              <input
                type="email"
                value={adminEmail}
                onChange={event => setAdminEmail(event.target.value)}
                placeholder="Administrator email"
              />

              <label>Password</label>
              <input
                type="password"
                value={adminPassword}
                onChange={event => setAdminPassword(event.target.value)}
                placeholder="Admin password"
              />

              <button onClick={() => void adminLogin()}>
                Login to Admin Testing Mode
              </button>
            </>
          )}

          {message && (
            <p className="notice">{message}</p>
          )}
        </section>
      </main>
    );
  }

  function renderStudentExamCard(exam: StudentExam) {
    return (
      <div className="panel" key={exam.id} style={{ marginBottom: 12 }}>
        <h3>{exam.title}</h3>
        <p><strong>Exam Date:</strong> {exam.startsAt ? new Date(exam.startsAt).toLocaleDateString() : "Not set"}</p>
        <p><strong>Start Time:</strong> {exam.startsAt ? new Date(exam.startsAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "Not set"}</p>
        <p><strong>End Time:</strong> {exam.endsAt ? new Date(exam.endsAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "Not set"}</p>
        <p>Status: <strong>{exam.status}</strong></p>
        <p>Violations: {exam.violationCount}</p>
        {(exam.status === "Submitted" || exam.status === "Violated") && exam.submittedAt ? (
          <p><strong>Submitted on:</strong> {new Date(exam.submittedAt).toLocaleString()}</p>
        ) : exam.startedAt ? (
          <p><strong>Started on:</strong> {new Date(exam.startedAt).toLocaleString()}</p>
        ) : null}
        {exam.status === "Not Started" || exam.status === "In Progress" ? (
          <button
            className="student-start-exam-button"
            onClick={() => void startStudentExam(exam)}
            style={{ backgroundColor: "#16a34a", color: "#ffffff", border: "1px solid #15803d", borderRadius: 8, padding: "10px 18px", fontWeight: 600, cursor: "pointer" }}
          >
            {cameraReady
              ? (exam.status === "In Progress" ? "Continue to Fullscreen & Resume" : "Continue to Fullscreen & Start")
              : (exam.status === "In Progress" ? "Resume Examination" : "Start Examination")}
          </button>
        ) : exam.status === "Submitted" || exam.status === "Violated" ? (
          <button
            className="student-view-result-button"
            onClick={() => void viewExamResult(exam)}
            style={{ backgroundColor: "#2563eb", color: "#ffffff", border: "1px solid #1d4ed8", borderRadius: 8, padding: "10px 18px", fontWeight: 600, cursor: "pointer" }}
          >
            View Result
          </button>
        ) : (
          <button disabled>
            {exam.status === "Upcoming" ? "Not Started Yet" : exam.status === "Expired" ? "Time Expired" : "Examination Closed"}
          </button>
        )}
      </div>
    );
  }

  // ===================================================
  // STUDENT DASHBOARD
  // ===================================================

  if (role === "student" && !activeExamId) {
    return (
      <main className="app">
        <style>{`
          .student-start-exam-button,
          .student-start-exam-button:hover,
          .student-start-exam-button:focus,
          .student-start-exam-button:active {
            background: #16a34a !important;
            background-color: #16a34a !important;
            border: 1px solid #15803d !important;
            color: #ffffff !important;
          }
          .student-view-result-button,
          .student-view-result-button:hover,
          .student-view-result-button:focus,
          .student-view-result-button:active {
            background: #2563eb !important;
            background-color: #2563eb !important;
            border: 1px solid #1d4ed8 !important;
            color: #ffffff !important;
          }
        `}</style>
        <header>
          <strong>Student Examination Dashboard</strong>
          <span>Camera disabled</span>
          <button
            className="secondary"
            onClick={logout}
          >
            Logout
          </button>
        </header>

        <section className="panel" style={{ margin: 12 }}>
          {dashboardLoading && !dashboardLoaded ? (
            <p>Loading examinations...</p>
          ) : studentExams.length === 0 ? (
            dashboardError ? (
              <p className="notice">{dashboardError}</p>
            ) : (
              <p>No published examinations are available.</p>
            )
          ) : (
            <>
              {([
                { title: "Start / Resume Examination", statuses: ["Not Started", "In Progress", "Upcoming", "Closed", "Expired"] },
                { title: "Submitted Examinations", statuses: ["Submitted"] },
                { title: "Violated Examinations", statuses: ["Violated"] }
              ] as const).map(section => {
                const sectionExams = studentExams
                  .filter(exam => (section.statuses as readonly string[]).includes(exam.status))
                  .sort((a, b) => {
                    const aTime = a.sortAt ? new Date(a.sortAt).getTime() : 0;
                    const bTime = b.sortAt ? new Date(b.sortAt).getTime() : 0;
                    return bTime - aTime;
                  });

                return (
                  <section
                    key={section.title}
                    className={`student-exam-section ${
                      section.title === "Start / Resume Examination"
                        ? "student-start-resume"
                        : section.title === "Submitted Examinations"
                          ? "student-submitted"
                          : "student-violated"
                    }`}
                    style={{ marginTop: 22 }}
                  >
                    <h2>{section.title} ({sectionExams.length})</h2>
                    {sectionExams.length === 0 ? (
                      <p>No examinations in this section.</p>
                    ) : sectionExams.map(renderStudentExamCard)}
                  </section>
                );
              })}
            </>
          )}

          {dashboardError && studentExams.length > 0 && (
            <p className="notice">{dashboardError}</p>
          )}

          {message && (
            <p className="notice">{message}</p>
          )}
        </section>
      </main>
    );
  }

  // ===================================================
  // STUDENT RESULT SCREEN
  // ===================================================

  if (role === "student" && resultData) {
    const summary = resultData.summary;

    return (
      <main className="app">
        <header>
          <strong>Examination Result — {activeExamTitle}</strong>
          <button className="secondary" onClick={() => void backToStudentDashboard()}>
            Back to Dashboard
          </button>
          <button className="secondary" onClick={logout}>Logout</button>
        </header>

        <section className="panel" style={{ margin: 12 }}>
          <h2>Result Summary</h2>
          <div className="toolbar" style={{ flexWrap: "wrap", gap: 18 }}>
            <p><strong>Marks:</strong> {summary.marksAwarded} / {summary.totalMarks}</p>
            <p><strong>Percentage:</strong> {Number(summary.percentage || 0).toFixed(2)}%</p>
            <p><strong>Passed test cases:</strong> {summary.passedCount}</p>
            <p><strong>Failed test cases:</strong> {summary.failedCount}</p>
            <p><strong>Not attempted questions:</strong> {summary.notAttemptedCount}</p>
          </div>
          <p><strong>Submission status:</strong> {resultData.session.status}</p>
          {resultData.session.submittedAt && (
            <p><strong>Submitted on:</strong> {new Date(resultData.session.submittedAt).toLocaleString()}</p>
          )}
        </section>

        <section className="panel" style={{ margin: 12 }}>
          <h2>Question-wise Result</h2>
          {resultData.results.map((item, itemIndex) => (
            <div className="panel" key={item.questionId} style={{ marginBottom: 14 }}>
              <h3>Q{item.questionOrder || itemIndex + 1}. {item.title}</h3>
              <p><strong>Status:</strong> {item.status}</p>
              <p><strong>Marks:</strong> {item.marksAwarded} / {item.totalMarks}</p>
              <p><strong>Visible test cases:</strong> {item.visibleDetails.filter(testCase => testCase.passed).length} passed, {item.visibleDetails.filter(testCase => !testCase.passed).length} failed</p>
              <p><strong>Hidden test cases:</strong> {item.hiddenSummary.passed} passed, {item.hiddenSummary.failed} failed, {item.hiddenSummary.total} total</p>

              {item.visibleDetails.length > 0 && (
                <>
                  <h4>Visible Test Case Details</h4>
                  {item.visibleDetails.map((testCase, testIndex) => (
                    <div className="sample" key={testCase.testCaseId || testIndex}>
                      <strong>Test Case {testIndex + 1}: {testCase.passed ? "Passed" : "Failed"}</strong>
                      <p>Marks awarded: {testCase.marksAwarded}</p>
                      <p>Status: {testCase.status}</p>
                      {testCase.expectedOutput !== undefined && (
                        <>
                          <p><strong>Expected Output</strong></p>
                          <pre>{testCase.expectedOutput ?? ""}</pre>
                          <p><strong>Your Output</strong></p>
                          <pre>{testCase.actualOutput ?? ""}</pre>
                        </>
                      )}
                    </div>
                  ))}
                </>
              )}
              {item.notAttempted && <p>This question was not attempted.</p>}
            </div>
          ))}
        </section>
        {message && <p className="notice">{message}</p>}
      </main>
    );
  }

  // ===================================================
  // ADMIN DASHBOARD
  // ===================================================

  if (role === "admin") {
    return (
      <main className="app">
        <header>
          <strong>Admin Testing Mode</strong>
          <span>{adminRole === "super_admin" ? "Super Admin" : "Regular Admin"}</span>
          <span>No timer</span>
          <span>Camera not required</span>

          <button
            className="secondary"
            onClick={logout}
          >
            Logout
          </button>
        </header>

        {adminRole === "super_admin" && (
          <section className="panel admin-section" style={{ margin: 12 }}>
            <div className="toolbar" style={{ justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <h2 style={{ marginBottom: 4 }}>Manage Administrators</h2>
                <p style={{ marginTop: 0 }}>Only Super Admins can create, edit, activate, deactivate or delete administrator accounts.</p>
              </div>
              <button type="button" className="secondary" onClick={() => void loadManagedAdmins()} disabled={adminListLoading}>
                {adminListLoading ? "Refreshing..." : "Refresh List"}
              </button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 10, marginBottom: 12 }}>
              <label>Display Name
                <input value={adminFormName} onChange={e => setAdminFormName(e.target.value)} placeholder="Administrator name" style={{ display: "block", width: "100%", padding: 9, marginTop: 5 }} />
              </label>
              <label>Email Address
                <input type="email" value={adminFormEmail} onChange={e => setAdminFormEmail(e.target.value)} placeholder="name@example.com" style={{ display: "block", width: "100%", padding: 9, marginTop: 5 }} />
              </label>
              <label>{adminFormId ? "New Password (optional)" : "Password (minimum 8 characters)"}
                <input type="password" value={adminFormPassword} onChange={e => setAdminFormPassword(e.target.value)} placeholder={adminFormId ? "Leave blank to keep current password" : "Set initial password"} style={{ display: "block", width: "100%", padding: 9, marginTop: 5 }} />
              </label>
              <label>Administrator Role
                <select value={adminFormRole} onChange={e => setAdminFormRole(e.target.value as "super_admin" | "admin")} style={{ display: "block", width: "100%", padding: 9, marginTop: 5 }}>
                  <option value="admin">Regular Admin</option>
                  <option value="super_admin">Super Admin</option>
                </select>
              </label>
            </div>
            <div className="toolbar" style={{ gap: 8, marginBottom: 14 }}>
              <button type="button" disabled={adminSaving} onClick={() => void saveManagedAdmin()}>{adminSaving ? "Saving..." : adminFormId ? "Update Administrator" : "Add Administrator"}</button>
              {adminFormId && <button type="button" className="secondary" onClick={resetAdminForm}>Cancel Edit</button>}
            </div>

            {adminListLoading ? <p>Loading administrator accounts...</p> : managedAdmins.length === 0 ? <p>No administrator accounts found.</p> : (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead><tr><th style={{ textAlign: "left", padding: 8 }}>Name</th><th style={{ textAlign: "left", padding: 8 }}>Email</th><th style={{ textAlign: "left", padding: 8 }}>Role</th><th style={{ textAlign: "left", padding: 8 }}>Status</th><th style={{ textAlign: "left", padding: 8 }}>Actions</th></tr></thead>
                  <tbody>{managedAdmins.map(admin => (
                    <tr key={admin.id}>
                      <td style={{ padding: 8, borderTop: "1px solid #ddd" }}>{admin.displayName}</td>
                      <td style={{ padding: 8, borderTop: "1px solid #ddd" }}>{admin.email}</td>
                      <td style={{ padding: 8, borderTop: "1px solid #ddd" }}>{admin.role === "super_admin" ? "Super Admin" : "Regular Admin"}</td>
                      <td style={{ padding: 8, borderTop: "1px solid #ddd" }}>{admin.isActive ? "Active" : "Inactive"}</td>
                      <td style={{ padding: 8, borderTop: "1px solid #ddd" }}>
                        <div className="toolbar" style={{ gap: 6, flexWrap: "wrap" }}>
                          <button type="button" className="secondary" onClick={() => beginAdminEdit(admin)}>Edit</button>
                          <button type="button" className="secondary" onClick={() => void changeManagedAdminStatus(admin)}>{admin.isActive ? "Deactivate" : "Activate"}</button>
                          <button type="button" onClick={() => void deleteManagedAdmin(admin)} style={{ background: "#dc2626" }}>Delete</button>
                        </div>
                      </td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </section>
        )}

        <section className="panel admin-section admin-create-exam" style={{ margin: 12 }}>
          <h2>Create Examination</h2>

          <label>Examination Title</label>
          <input
            value={newExamTitle}
            onChange={event => setNewExamTitle(event.target.value)}
            placeholder="Enter examination title"
            style={{
              display: "block",
              width: "100%",
              maxWidth: 500,
              padding: 10,
              margin: "6px 0 12px"
            }}
          />

          <div
            className="toolbar"
            style={{ flexWrap: "wrap", gap: 12 }}
          >
            <label>
              Duration (minutes)
              <input
                type="number"
                min={1}
                max={600}
                value={newExamDuration}
                onChange={event =>
                  setNewExamDuration(Number(event.target.value))
                }
                style={{
                  display: "block",
                  padding: 8,
                  width: 130
                }}
              />
            </label>

            <label>
              Maximum violations
              <input
                type="number"
                min={0}
                max={20}
                value={newExamViolations}
                onChange={event =>
                  setNewExamViolations(Number(event.target.value))
                }
                style={{
                  display: "block",
                  padding: 8,
                  width: 130
                }}
              />
            </label>
          </div>

          <div className="toolbar" style={{ flexWrap: "wrap", gap: 12, marginTop: 14 }}>
            <label>
              Examination Date *
              <input
                type="date"
                required
                value={newExamDate}
                onChange={event => setNewExamDate(event.target.value)}
                style={{ display: "block", padding: 8, marginTop: 6 }}
              />
            </label>
            <label>
              Start Time *
              <input
                type="time"
                required
                value={newExamStartTime}
                onChange={event => setNewExamStartTime(event.target.value)}
                style={{ display: "block", padding: 8, marginTop: 6 }}
              />
            </label>
            <label>
              End Time *
              <input
                type="time"
                required
                value={newExamEndTime}
                onChange={event => setNewExamEndTime(event.target.value)}
                style={{ display: "block", padding: 8, marginTop: 6 }}
              />
            </label>
          </div>

          <label style={{ display: "block", margin: "12px 0" }}>
            <input
              type="checkbox"
              checked={newExamPublished}
              onChange={event =>
                setNewExamPublished(event.target.checked)
              }
            />
            {" "}Publish immediately
          </label>

          <button
            disabled={creatingExam}
            onClick={() => void createAdminExam()}
          >
            {creatingExam ? "Creating..." : "Create Examination"}
          </button>

        </section>

        <section className="panel admin-section admin-manage-exams" style={{ margin: 12 }}>
          <h2>Manage Examinations</h2>
          <p>Remove an examination that is no longer required. Removal permanently deletes its related questions and examination records.</p>
          {adminExams.length === 0 ? (
            <p>No examinations are available.</p>
          ) : (
            <div style={{ display: "grid", gap: 10 }}>
              {adminExams.map(exam => (
                <div key={`manage-${exam.id}`} className="toolbar" style={{ justifyContent: "space-between", alignItems: "center", gap: 12, border: "1px solid #d1d5db", borderRadius: 8, padding: 12 }}>
                  <div>
                    <strong>{exam.title}</strong>
                    <div style={{ fontSize: 13, opacity: 0.8 }}>{exam.is_published ? "Published" : "Draft"}</div>
                  </div>
                  <button
                    type="button"
                    disabled={removingExamId === exam.id}
                    onClick={() => void removeAdminExam(exam)}
                    style={{ background: "#dc2626", color: "#ffffff", border: "1px solid #b91c1c", borderRadius: 8, padding: "9px 14px", fontWeight: 600, cursor: removingExamId === exam.id ? "not-allowed" : "pointer" }}
                  >
                    {removingExamId === exam.id ? "Removing..." : "Remove Examination"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="panel admin-section admin-submission-reports" style={{ margin: 12 }}>
          <h2>Student Submission Reports</h2>
          <p>
            Select an examination and download the student submission report,
            including student details, submission status, timestamps and marks.
          </p>
          <div className="toolbar" style={{ flexWrap: "wrap", gap: 10 }}>
            <select
              aria-label="Select examination for student submission report"
              value={reportExamId}
              onChange={event => setReportExamId(event.target.value)}
              style={{ padding: 10, minWidth: 260 }}
            >
              <option value="">Select examination for report</option>
              {adminExams.map(exam => (
                <option value={exam.id} key={`report-${exam.id}`}>
                  {exam.title}{exam.is_published ? " (Published)" : " (Draft)"}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!reportExamId || downloadingReport}
              onClick={() => void downloadSubmissionReport(reportExamId)}
              style={{
                background: "#2563eb",
                color: "#ffffff",
                border: "1px solid #2563eb",
                padding: "10px 16px",
                borderRadius: 8,
                fontWeight: 600,
                cursor: !reportExamId || downloadingReport ? "not-allowed" : "pointer"
              }}
            >
              {downloadingReport ? "Generating Report..." : "Generate Student Submission Report"}
            </button>
            <button
              type="button"
              disabled={downloadingReport}
              onClick={() => void downloadBulkSubmissionReport()}
              style={{
                background: "#15803d",
                color: "#ffffff",
                border: "1px solid #15803d",
                padding: "10px 16px",
                borderRadius: 8,
                fontWeight: 600,
                cursor: downloadingReport ? "not-allowed" : "pointer"
              }}
            >
              {downloadingReport ? "Generating Report..." : "Generate Bulk Report (All Examinations)"}
            </button>
          </div>
        </section>

        <section className="panel admin-section admin-proctoring-events" style={{ margin: 12 }}>
          <h2>Camera Proctoring Review</h2>
          <p>Review face absence, multiple-face, head-direction and camera-obstruction alerts. These alerts are evidence for review, not automatic proof of malpractice.</p>
          <div className="toolbar" style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
            <button type="button" disabled={!(reportExamId || adminExamId) || proctoringEventsLoading} onClick={() => void loadProctoringEvents()}>
              {proctoringEventsLoading ? "Loading Events..." : "Load Camera Events for Selected Examination"}
            </button>
          </div>
          {proctoringEvents.length > 0 ? (
            <div style={{ overflowX: "auto", marginTop: 12 }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead><tr><th align="left">Time</th><th align="left">Student</th><th align="left">Roll Number</th><th align="left">Event</th><th align="left">Severity</th><th align="left">Details</th></tr></thead>
                <tbody>{proctoringEvents.map(event => (
                  <tr key={event.id}>
                    <td style={{ padding: 8, borderTop: "1px solid #ddd", whiteSpace: "nowrap" }}>{new Date(event.createdAt).toLocaleString()}</td>
                    <td style={{ padding: 8, borderTop: "1px solid #ddd" }}>{event.studentName || "Unknown"}</td>
                    <td style={{ padding: 8, borderTop: "1px solid #ddd" }}>{event.rollNumber || "—"}</td>
                    <td style={{ padding: 8, borderTop: "1px solid #ddd" }}>{event.eventType.replace(/_/g, " ")}</td>
                    <td style={{ padding: 8, borderTop: "1px solid #ddd" }}>{event.severity}</td>
                    <td style={{ padding: 8, borderTop: "1px solid #ddd", maxWidth: 280, overflowWrap: "anywhere" }}>{JSON.stringify(event.details || {})}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : (
            <p style={{ marginTop: 10 }}>No camera events loaded. Select an examination above and load its events.</p>
          )}
        </section>

        <section className="panel admin-section admin-code-testing" style={{ margin: 12 }}>
          <hr style={{ margin: "18px 0" }} />

          <h2>Administrator Code Testing</h2>

          <label>Select Examination</label>

          <div
            className="toolbar"
            style={{ flexWrap: "wrap", gap: 10 }}
          >
            <select
              value={adminExamId}
              onChange={event =>
                void loadAdminExam(event.target.value)
              }
              style={{ padding: 10, minWidth: 260 }}
            >
              <option value="">Select examination</option>

              {adminExams.map(exam => (
                <option value={exam.id} key={exam.id}>
                  {exam.title}
                  {exam.is_published ? " (Published)" : " (Draft)"}
                </option>
              ))}
            </select>

            <div className="toolbar" style={{ flexWrap: "wrap", gap: 12, marginTop: 12 }}>
              <label>
                New Start Date *
                <input
                  type="date"
                  required
                  value={republishStartDate}
                  onChange={event => setRepublishStartDate(event.target.value)}
                  style={{ display: "block", padding: 8, marginTop: 6 }}
                />
              </label>
              <label>
                New Start Time *
                <input
                  type="time"
                  required
                  value={republishStartTime}
                  onChange={event => setRepublishStartTime(event.target.value)}
                  style={{ display: "block", padding: 8, marginTop: 6 }}
                />
              </label>
              <label>
                New End Date *
                <input
                  type="date"
                  required
                  value={republishEndDate}
                  onChange={event => setRepublishEndDate(event.target.value)}
                  style={{ display: "block", padding: 8, marginTop: 6 }}
                />
              </label>
              <label>
                New End Time *
                <input
                  type="time"
                  required
                  value={republishEndTime}
                  onChange={event => setRepublishEndTime(event.target.value)}
                  style={{ display: "block", padding: 8, marginTop: 6 }}
                />
              </label>
            </div>

            <button
              disabled={!adminExamId || publishingExam}
              onClick={() => void publishAdminExam()}
            >
              {publishingExam
                ? "Publishing..."
                : adminExams.find(exam => exam.id === adminExamId)?.is_published
                  ? "Republish Examination"
                  : "Publish Examination"}
            </button>
          </div>

          <p>
            Test code without a timer, webcam, fullscreen, violations or automatic submission. Admin drafts are stored separately from student submissions.
          </p>

          {message && (
            <p className="notice">{message}</p>
          )}
        </section>

        {adminExamId && (
          <section className="panel admin-section admin-create-problem" style={{ margin: 12 }}>
            <h2>Create Problem Statement</h2>
            <p>
              Add a coding question to the selected examination. At least one test case is required.
              Mark test cases as hidden when they should be used only for final evaluation.
            </p>

            <label>Problem Title</label>
            <input
              value={newQuestionTitle}
              onChange={event => setNewQuestionTitle(event.target.value)}
              placeholder="e.g. Sum of Two Numbers"
              style={{ display: "block", width: "100%", padding: 10, margin: "6px 0 12px" }}
            />

            <label>Problem Statement</label>
            <textarea
              rows={6}
              value={newQuestionProblem}
              onChange={event => setNewQuestionProblem(event.target.value)}
              placeholder="Describe the problem clearly..."
              style={{ display: "block", width: "100%", padding: 10, margin: "6px 0 12px" }}
            />

            <div className="toolbar" style={{ flexWrap: "wrap", gap: 12 }}>
              <label style={{ flex: "1 1 280px" }}>
                Input Description
                <textarea
                  rows={3}
                  value={newQuestionInputDescription}
                  onChange={event => setNewQuestionInputDescription(event.target.value)}
                  placeholder="Describe the input format"
                  style={{ display: "block", width: "100%", padding: 8, marginTop: 6 }}
                />
              </label>
              <label style={{ flex: "1 1 280px" }}>
                Output Description
                <textarea
                  rows={3}
                  value={newQuestionOutputDescription}
                  onChange={event => setNewQuestionOutputDescription(event.target.value)}
                  placeholder="Describe the expected output format"
                  style={{ display: "block", width: "100%", padding: 8, marginTop: 6 }}
                />
              </label>
            </div>

            <div className="toolbar" style={{ flexWrap: "wrap", gap: 12, marginTop: 12 }}>
              <label>
                Question Marks
                <input type="number" min={1} value={newQuestionMarks}
                  onChange={event => setNewQuestionMarks(Number(event.target.value))}
                  style={{ display: "block", width: 120, padding: 8 }} />
              </label>
              <label>
                Time Limit (seconds)
                <input type="number" min={1} max={3600} value={newQuestionTimeLimit}
                  onChange={event => setNewQuestionTimeLimit(Number(event.target.value))}
                  style={{ display: "block", width: 140, padding: 8 }} />
              </label>
              <label>
                Memory Limit (KB)
                <input type="number" min={1024} max={1048576} value={newQuestionMemoryLimit}
                  onChange={event => setNewQuestionMemoryLimit(Number(event.target.value))}
                  style={{ display: "block", width: 140, padding: 8 }} />
              </label>
              <label>
                Execution Limit (seconds)
                <input type="number" min={1} max={30} step="0.5" value={newQuestionExecutionLimit}
                  onChange={event => setNewQuestionExecutionLimit(Number(event.target.value))}
                  style={{ display: "block", width: 150, padding: 8 }} />
              </label>
            </div>

            <h3>Allowed Programming Languages</h3>
            <div className="toolbar" style={{ flexWrap: "wrap", gap: 14 }}>
              {languages.map(([value, label]) => (
                <label key={value} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <input
                    type="checkbox"
                    checked={newQuestionLanguages.includes(value)}
                    onChange={event => setNewQuestionLanguages(previous =>
                      event.target.checked
                        ? [...previous, value]
                        : previous.filter(item => item !== value)
                    )}
                  />
                  {label}
                </label>
              ))}
            </div>

            <h3>Test Cases</h3>
            {newQuestionTestCases.map((testCase, testIndex) => (
              <div className="sample" key={testIndex} style={{ marginBottom: 12 }}>
                <div className="toolbar" style={{ justifyContent: "space-between", alignItems: "center" }}>
                  <strong>Test Case {testIndex + 1}</strong>
                  <button
                    type="button"
                    className="secondary"
                    disabled={newQuestionTestCases.length === 1}
                    onClick={() => setNewQuestionTestCases(previous => previous.filter((_, i) => i !== testIndex))}
                  >
                    Remove
                  </button>
                </div>
                <div className="toolbar" style={{ flexWrap: "wrap", gap: 12 }}>
                  <label style={{ flex: "1 1 280px" }}>
                    Input
                    <textarea rows={3} value={testCase.input}
                      onChange={event => setNewQuestionTestCases(previous => previous.map((item, i) => i === testIndex ? { ...item, input: event.target.value } : item))}
                      placeholder="Enter test input" style={{ display: "block", width: "100%", padding: 8 }} />
                  </label>
                  <label style={{ flex: "1 1 280px" }}>
                    Expected Output
                    <textarea rows={3} value={testCase.expectedOutput}
                      onChange={event => setNewQuestionTestCases(previous => previous.map((item, i) => i === testIndex ? { ...item, expectedOutput: event.target.value } : item))}
                      placeholder="Enter exact expected output" style={{ display: "block", width: "100%", padding: 8 }} />
                  </label>
                </div>
                <div className="toolbar" style={{ gap: 16, marginTop: 8, alignItems: "center" }}>
                  <label>
                    Marks
                    <input type="number" min={0} step="0.5" value={testCase.marks}
                      onChange={event => setNewQuestionTestCases(previous => previous.map((item, i) => i === testIndex ? { ...item, marks: Number(event.target.value) } : item))}
                      style={{ display: "block", width: 100, padding: 8 }} />
                  </label>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, marginTop: 18 }}>
                    <input type="checkbox" checked={testCase.isHidden}
                      onChange={event => setNewQuestionTestCases(previous => previous.map((item, i) => i === testIndex ? { ...item, isHidden: event.target.checked } : item))} />
                    Hidden test case
                  </label>
                </div>
              </div>
            ))}

            <div className="toolbar" style={{ flexWrap: "wrap", gap: 10 }}>
              <button type="button" className="secondary"
                disabled={newQuestionTestCases.length >= 100}
                onClick={() => setNewQuestionTestCases(previous => [...previous, { input: "", expectedOutput: "", isHidden: false, marks: 0 }])}>
                Add Test Case
              </button>
              <button type="button" disabled={creatingQuestion} onClick={() => void createAdminQuestion()}>
                {creatingQuestion ? "Saving Problem..." : "Save Problem Statement"}
              </button>
            </div>
          </section>
        )}

        {questions.length > 0 ? (
          <div className="workspace">
            <aside>
              <h3>Questions</h3>

              {questions.map((question, questionIndex) => (
                <button
                  className={
                    questionIndex === index
                      ? "selected"
                      : "secondary"
                  }
                  key={question.id}
                  onClick={() => {
                    void saveDraft();
                    setIndex(questionIndex);
                    setOutput("");
                    void loadAdminDraft(adminExamId, question);
                  }}
                >
                  {questionIndex + 1}. {question.title}
                </button>
              ))}
            </aside>

            <section className="question">
              <h2>{q?.title}</h2>
              <p>{q?.problem_statement}</p>

              <h4>Input</h4>
              <p>{q?.input_description}</p>

              <h4>Output</h4>
              <p>{q?.output_description}</p>

              <h4>Sample test cases</h4>

              {q?.sample_cases.map((sample, sampleIndex) => (
                <div className="sample" key={sample.id}>
                  <b>Sample {sampleIndex + 1}</b>
                  <pre>{sample.input}</pre>
                  <pre>{sample.expectedOutput}</pre>
                </div>
              ))}
            </section>

            <section className="editor">
              <div className="toolbar">
                <select
                  value={language}
                  onChange={event => {
                    // Code is stored independently for each question/language.
                    setLanguage(event.target.value);
                  }}
                >
                  {languages.map(([value, label]) => (
                    <option value={value} key={value}>
                      {label}
                    </option>
                  ))}
                </select>

                <button onClick={() => void saveDraft()}>
                  Save Draft
                </button>

                <button onClick={() => void adminRun(false)}>
                  Run Samples
                </button>

                <button onClick={() => void adminEvaluate()}>
                  Evaluate Manually
                </button>
              </div>

              <Editor
                height="48vh"
                theme="vs-dark"
                language={
                  language === "cpp"
                    ? "cpp"
                    : language === "javascript"
                      ? "javascript"
                      : language
                }
                value={code}
                onChange={value =>
                  q && setCodes(previous => ({
                    ...previous,
                    [codeKey(q.id, language)]: value || ""
                  }))
                }
                options={{
                  fontSize: 14,
                  minimap: { enabled: false },
                  automaticLayout: true
                }}
              />

              <label>Custom Input</label>

              <textarea
                rows={4}
                value={customInput}
                onChange={event => setCustomInput(event.target.value)}
                placeholder="Enter custom input here"
                style={{
                  width: "100%",
                  padding: 10,
                  marginTop: 6
                }}
              />

              <button
                style={{ marginTop: 8 }}
                onClick={() => void adminRun(true)}
              >
                Run with Custom Input
              </button>

              <div className="output">
                <b>Output / evaluation</b>
                <pre>{output || "Run your code to see output."}</pre>
              </div>
            </section>
          </div>
        ) : (
          <p style={{ padding: 20 }}>
            Select an examination to load its questions.
          </p>
        )}
      </main>
    );
  }

  // ===================================================
  // STUDENT EXAMINATION WORKSPACE
  // ===================================================

  return (
    <main className="app">
      <header>
        <strong>
          {activeExamTitle || "Online Coding Examination"}
        </strong>

        <span>Time remaining: {fmt(remaining)}</span>
        <span style={{ color: cameraReady ? "#15803d" : "#b91c1c", fontWeight: 700 }}>
          {cameraReady ? "Camera proctoring active" : "Camera disconnected"}
        </span>
        <span style={{ color: faceDetectionStatus === "Active" ? "#15803d" : "#b45309", fontWeight: 600 }}>
          Face AI: {faceDetectionStatus} {faceDetectionStatus === "Active" ? `(${detectedFaceCount} face${detectedFaceCount === 1 ? "" : "s"})` : ""}
        </span>
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          aria-label="Live camera preview for examination proctoring"
          style={{ width: 120, height: 84, objectFit: "cover", borderRadius: 8, border: "2px solid #64748b", background: "#111827" }}
        />
      </header>

      {!examStarted ? (
        <section className="panel setup">
          <h2>Loading examination</h2>
          <p>{message || "Preparing your examination..."}</p>
        </section>
      ) : (
        <div className="workspace">
          <aside>
            <h3>Questions</h3>

            {questions.map((question, questionIndex) => (
              <button
                className={
                  questionIndex === index
                    ? "selected"
                    : "secondary"
                }
                key={question.id}
                onClick={() => {
                  void saveDraft();
                  setIndex(questionIndex);
                  setOutput("");
                }}
              >
                {questionIndex + 1}. {question.title}
              </button>
            ))}
          </aside>

          <section className="question">
            <h2>{q?.title}</h2>
            <p>{q?.problem_statement}</p>

            <h4>Input</h4>
            <p>{q?.input_description}</p>

            <h4>Output</h4>
            <p>{q?.output_description}</p>

            <h4>Sample test cases</h4>

            {q?.sample_cases.map((sample, sampleIndex) => (
              <div className="sample" key={sample.id}>
                <b>Sample {sampleIndex + 1}</b>
                <pre>{sample.input}</pre>
                <pre>{sample.expectedOutput}</pre>
              </div>
            ))}
          </section>

          <section className="editor">
            <div className="toolbar">
              <select
                value={language}
                onChange={event => {
                  // Code is stored independently for each question/language.
                  setLanguage(event.target.value);
                }}
              >
                {languages.map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
              </select>

              <button onClick={() => void runSamples()}>
                Run samples
              </button>

              <button onClick={() => void submit("manual")}>
                Submit exam
              </button>
            </div>

            <Editor
              height="62vh"
              theme="vs-dark"
              language={
                language === "cpp"
                  ? "cpp"
                  : language === "javascript"
                    ? "javascript"
                    : language
              }
              value={code}
              onChange={value =>
                q && setCodes(previous => ({
                  ...previous,
                  [codeKey(q.id, language)]: value || ""
                }))
              }
              options={{
                fontSize: 14,
                minimap: { enabled: false },
                automaticLayout: true
              }}
            />

            <div className="output">
              <b>Output / status</b>
              <pre>
                {output || "Run your code to see sample results."}
              </pre>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}