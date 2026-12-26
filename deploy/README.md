# Linux VPS: private job runner

This deployment is intended for **trusted websites and configurations you own or are authorised to test**. It does not install a daemon or HTTP MCP server, publish ports, open SSH, alter firewall rules, or configure Docker itself. The MCP interface remains stdio.

## Supported target

- GitHub CI: explicit Ubuntu 24.04 x64, Node.js 24.24.0 LTS; Playwright 1.66.1; Chrome Headless Shell 161.0.8219.4 (Playwright revision 1260). Playwright's versioned browser manifest supplies the Chromium executable, not the host's Chrome.
- Container: pinned multi-platform Node 24.24.0 Debian 12 slim image digest, with only the required Chromium headless shell and FFmpeg. Linux amd64/arm64 supported by upstream packages; CI exercises x64 only. Node 22/24/26 are accepted for native use. The installer checks Linux, architecture, available resources, local Docker Engine and Docker data filesystem before building. Python 3.9+.
- The base image and npm packages are pinned; Debian packages are installed from the security-updated distribution repositories, so rebuilds are reproducible at the application/browser level but not guaranteed byte-identical. Refresh the digest/lockfile deliberately and re-run tests for security updates. No browser downgrade or fallback in container mode.

Playwright documentation: https://playwright.dev/docs/intro and https://playwright.dev/docs/docker. The seccomp policy is derived from the Playwright v1.66.1 upstream Docker profile (https://github.com/microsoft/playwright/blob/v1.66.1/utils/docker/seccomp_profile.json; Apache-2.0; see seccomp-profile-LICENSE.txt). It permits the namespace operations Chromium needs without privileged mode. The sole additional syscall allowance is `chroot`, required by Chromium’s namespace sandbox: the kernel still enforces CAP_SYS_CHROOT in the calling user namespace. All outer container capabilities remain dropped. See https://chromium.googlesource.com/chromium/src/+/lkgr/sandbox/linux/services/credentials.cc. Do not disable the sandbox to bypass a launch failure.

## Installation

Prerequisites: Docker Engine (local Linux Unix socket; no remote context), Python 3.9+, two logical CPUs, at least 1.5 GiB *available* RAM and 5 GiB available disk in both the source and Docker data filesystem. 4 GiB RAM and 10 GiB free disk recommended on a small VPS, especially for video. Use a host administrator to install Docker separately. Docker access is powerful; use a dedicated account and engine where possible. If the Docker data-root cannot be checked due to permissions, use an administrator-approved local execution (e.g. sudo for installation); do not chmod the Docker directories.

From the reviewed source checkout:

```sh
python3 deploy/install-vps.py --source . --dry-run
python3 deploy/install-vps.py --source . --install
```

Dry-run performs read-only checks, prints commands and reports blockers with exit 2. Install builds a source-hash versioned image and runs a real full smoke test in an isolated container. An existing verified image is re-tested rather than overwritten. On a failed self-test the newly created image tag is removed if it is still the same image; other images, workspaces, volumes and build caches are never pruned. If the installation is interrupted before an image is created, no tag is rolled back; Docker build cache may remain. No host packages are installed by this script.

## Run on a dedicated job folder

Prepare a folder with trusted config(s) and no unrelated secrets. A non-root operator runs with their own UID/GID; when run using sudo/root the mounted workspace must already be writable by UID/GID 1000. Never mount your home, Docker socket or the VPS root filesystem.

```sh
mkdir -p "$HOME/snapcrawl-job"
# Place capture-config.json and workflow-recorder.config.json in that folder.
python3 deploy/install-vps.py --source . --workspace "$HOME/snapcrawl-job" --run capture --config capture-config.json
python3 deploy/install-vps.py --source . --workspace "$HOME/snapcrawl-job" --run record --config workflow-recorder.config.json
python3 deploy/install-vps.py --source . --workspace "$HOME/snapcrawl-job" --run baseline save --dir output/social
python3 deploy/install-vps.py --source . --workspace "$HOME/snapcrawl-job" --run ci --config capture-config.json --threshold 0
```

No network access by default: local file fixtures work, host localhost does not. To test a containerised application, create a dedicated internal Docker network, attach the target application and supply its service hostname in the config. Pass `--network my-qa-network` **before** `--run`. If you deliberately choose an internet-connected network, enforce destination/egress restrictions outside Snapcrawl; bridge networking is not an SSRF defence and can allow access to private services. Do not allow untrusted users to specify arbitrary URLs or configurations. Do not configure a cloud metadata route or supply host credentials.

For MCP, launch the same command with `--run mcp` using STDIO transport (not a public HTTP service). All diagnostics from the Python launcher go to stderr on live jobs. The MCP server admits only one mutating operation at a time, with a 300-second cap on capture/record and a 15-minute session cap, so clients may need to reconnect. Callers should configure their own timeout at least as long as the intended job.

Container job limits: 2 CPUs, 1.5 GiB memory (no extra swap), 256 PIDs, 256 MiB private shared memory, 512 MiB temporary space, read-only root, unprivileged UID, dropped capabilities, no-new-privileges, default network none, Chromium sandbox enabled, and a dedicated writable workspace only. Entrypoint caps normal jobs at 300 seconds with five seconds of termination grace, and installer removes its named container if the outer deadline expires. Capture parallelism is 1 by default and capped at 4; use 1–2 on small VPS machines. Explicit browser action timeout is 1–120000 ms. A disk quota on the workspace and trusted-target-only policy are still needed for hostile pages/large outputs. Do not use this as a multitenant untrusted crawler.

## Native development and verification

On a supported Ubuntu 24.04 host with Node 24.24.0 installed:

```sh
npm ci
npm audit --audit-level=low
sudo apt-get update && sudo apt-get install -y --no-install-recommends ffmpeg
npx --no-install playwright install --with-deps --only-shell chromium
npm test
python3 -m unittest discover -s tests -p 'test_install_vps.py' -v
```

FFmpeg is now the version maintained by your operating system, not ffmpeg-static's install-time external binary. For recording outside the container install FFmpeg with libx264 or set an absolute FFMPEG_BIN path. Non-Chromium/headful alternatives remain available in native mode with their own browser installations; the VPS container intentionally supports headless bundled Chromium only.

The real integration test starts a fictional local HTTP site and uses the **built** CLI and MCP stdio transport: tool list/status, real PNG capture, baseline pass, intentional pixel change failure, overlay, restored baseline pass, and MP4/H.264 inspection with ffprobe. CI fails if browser install, browser execution, FFmpeg, tests or audit fail. It also builds and verifies the container using the installer.
