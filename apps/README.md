# DeepTutor Apps

Each client has its own README, dependencies and build scripts. The desktop
app runs the DeepTutor core and displays the `web/` interface. This fork also
provides a native tablet app that stores study data on the device and calls
the configured model services directly.

| Folder     | Client                  | Platforms          | Status                     |
| ---------- | ----------------------- | ------------------ | -------------------------- |
| `desktop/` | Open DeepTutor (Electron) | MacOS (Apple Silicon, Intel), Windows (x64) | Preview, built on every release |
| [`android/`](android/README.md) | DeepTutor Lite (Kotlin) | Android tablets | Local preview, versioned independently |

Desktop platforms share `desktop/`; each build target has its own folder in
`desktop/platforms/`, so a Linux build belongs there rather than in a new app.

Desktop apps are versioned with the core they ship and use the full name, e.g.
`Open DeepTutor for MacOS with Apple Silicon v<version>` or
`Open DeepTutor for Windows v<version>`, next to the web UI's
`Open DeepTutor Web v<version>`.
