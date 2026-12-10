# Proctored Coding Examination – Starter Project

This is a runnable starter scaffold for the agreed examination system. It includes:
- React + TypeScript + Monaco Editor frontend
- Express backend
- PostgreSQL schema for students, exams, questions, per-test-case marks, sessions, submissions, results, violations and webcam captures
- Judge0 integration for C, C++, Java, Python and JavaScript
- Email OTP login using SMTP
- Student exam page with autosave, webcam capture every 30 seconds, fullscreen event reporting and deadline-based auto-submit trigger

## Important
This is a development starter, not a production-ready proctoring product. Before a real examination, add HTTPS, production email provider, private object storage, rate limiting, robust authentication/session hardening, monitoring, backups, load testing, and independent server-side deadline workers. Browser monitoring cannot prove cheating or prevent a student from using another device.

## Requirements
- Node.js 20+
- PostgreSQL 15+
- Judge0 CE instance/API
- SMTP credentials
- HTTPS origin for camera/fullscreen access (localhost is allowed for development)

## Setup

### 1. Database
Create a PostgreSQL database, then run:
```bash
psql "$DATABASE_URL" -f database/schema.sql
```

### 2. Backend
```bash
cd backend
cp .env.example .env
npm install
npm run dev
```
Fill `.env` with database, SMTP and Judge0 settings.

### 3. Frontend
In another terminal:
```bash
cd frontend
cp .env.example .env
npm install
npm run dev
```
Open the Vite URL. Configure `VITE_API_URL` if the backend is not at `http://localhost:4000`.

## Admin Testing Mode
The frontend has separate Student Login and Admin Testing tabs. Admin Testing uses an administrator email/password and is deliberately isolated from student examination sessions:
- no countdown timer or deadline enforcement
- no camera, webcam capture, or fullscreen requirement
- no violation monitoring or automatic submission
- code can be saved as a private admin draft, run against visible samples or custom input, and manually evaluated against all test cases
- admin drafts do not appear in student submissions or student results

For an existing database, run the migration once:
```bash
psql "$DATABASE_URL" -f database/admin-testing-migration.sql
```
To create or reset an administrator account, set `ADMIN_EMAIL`, `ADMIN_PASSWORD` (at least 12 characters), and optionally `ADMIN_NAME` in `backend/.env`, then run:
```bash
cd backend
npm run create-admin
```
Return to `backend` and start the API with `npm run dev`. Sign in through the Admin Testing tab. Keep the admin password private; only give it to authorized examination administrators.

## Judge0 language IDs
Default IDs are configurable in `backend/.env`:
- C: 50
- C++: 54
- Java: 62
- Python: 71
- JavaScript: 63

Verify these IDs against your Judge0 installation.

## Security notes
- Hidden test data is fetched only by backend code; never return it from student APIs.
- The starter runs each hidden test individually through Judge0 and calculates the sum of marks for passed cases.
- For high-stakes use, run Judge0 in a hardened isolated environment with network disabled, resource limits, patched images and queue controls.
- The frontend countdown is for display only. The backend checks the persisted deadline on autosave/submit; add a scheduled worker to submit sessions even when the student closes the browser.
- The current webcam endpoint stores metadata only. Connect a private object-storage provider and upload the image bytes there; do not store public image URLs.
- Configure a retention/deletion policy and provide notice/consent before webcam capture.
