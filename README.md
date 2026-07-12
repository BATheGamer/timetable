# 🏃 Stride

A personal planner PWA — works on phone and laptop, installable to your home screen.
Day timetable in 30-minute slots, month calendar, recurring tasks and checklists,
goals with milestones and a focus timer, streaks and rewards, and a journal that
compiles into a memory booklet.

**Live app:** https://bathegamer.github.io/timetable/

## Install on your phone (home screen)

- **Android (Chrome):** open the link → tap the ⋮ menu → **Add to Home screen** (or the "Install app" banner).
- **iPhone (Safari):** open the link → tap the Share button → **Add to Home Screen**.

It then opens full-screen like a normal app and works offline.

## Features

- **Day view** — vertical time grid in 30-minute slots. Tap any empty slot to add a task there.
- **Month view** — calendar with colored dots per task; tap a day to see its agenda (e.g. tomorrow).
- **Recurring tasks** — daily, weekdays, weekly on chosen days, or monthly. Deleting lets you choose "just this day" or "all occurrences".
- **Important tasks (⭐)** — get a browser notification at the reminder time (default 5 min before). Tap 🔔 to grant permission.
- **Done check** — tick tasks off per day.
- **Offline** — everything is saved on-device and works with no internet.
- **Checklists (Lists tab)** — anytime lists with no time limit, or dated/recurring checklists that appear on the timetable with per-day tick reset.
- **Goals (Goals tab)** — goals with due dates, milestone checkpoints with a progress ring and confetti, a per-goal daily plan, a focus timer/stopwatch that earns stars, badges and day streaks, motivational quotes, and a photo/text journal that compiles into a scrapbook booklet.

## Cross-device sync (optional, free)

Out of the box each device keeps its own data. To sync phone ↔ laptop:

1. Go to https://console.firebase.google.com and create a project (free Spark plan).
2. Add a **Web app** to the project and copy the config object.
3. In **Build → Authentication → Sign-in method**, enable **Google**.
4. In **Authentication → Settings → Authorized domains**, add `bathegamer.github.io`.
5. In **Build → Firestore Database**, create a database (production mode) and set rules:

   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /users/{uid}/{document=**} {
         allow read, write: if request.auth != null && request.auth.uid == uid;
       }
     }
   }
   ```

6. Paste the config into `firebase-config.js` (replace `null`), commit, and push.
7. Open the app, tap ☁️, and sign in with Google on each device.

## Notification limitations

Notifications use the standard browser Notification API (no server). They fire while
the app or its tab is open (foreground or background on Android). They cannot wake the
phone when the app is fully closed — that would require a push server. On iPhone,
notifications only work when the app is installed to the home screen (iOS 16.4+).
