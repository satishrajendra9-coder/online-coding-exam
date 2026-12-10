## Important implementation gaps before production
1. Add a scheduled worker (BullMQ/Redis or pg-boss) to auto-submit active sessions when deadline_at passes, even if the browser is closed.
2. Add a question timer table/state and backend enforcement. Current schema includes per-question duration but starter frontend does not enforce per-question deadlines.
3. Implement real private object storage uploads for webcam images. Current capture endpoint only records metadata; frontend TODO deliberately avoids pretending images were uploaded.
4. Add admin authentication and protected CRUD endpoints for exams, questions and test cases. Seed/import data through controlled SQL or implement the admin module.
5. Add rate limiting, CAPTCHA/abuse controls for OTP, email normalization, OTP cleanup, session revocation and audit logging.
6. Move long-running evaluations to a background queue. The sample route currently evaluates synchronously and is unsuitable for high concurrency.
7. Enforce one active session per student/exam and define reconnection policy.
8. Add per-question submission UI and persist code independently for each language if required.
9. Review Judge0 statuses, output normalization, floating-point comparison policy, compile/runtime status mapping and language IDs for your Judge0 version.
10. Never expose hidden case inputs/expected outputs or detailed hidden case outcomes to student APIs.
