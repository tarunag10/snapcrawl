#!/usr/bin/env python3
"""Preview/build/verify a private Snapcrawl OCI image; never installs Docker or SSHs."""
from __future__ import annotations

import argparse
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import shlex
import shutil
import subprocess
import sys
import uuid

MIB = 1024 * 1024
MIN_RAM = 1536 * MIB
MIN_DISK = 5 * 1024 * MIB
LABEL = "org.snapcrawl.source-sha256"


def run(args, *, timeout=60, capture=False, check=True):
    return subprocess.run(
        list(map(str, args)), check=check, timeout=timeout,
        text=True, capture_output=capture,
    )


def source_digest(root: Path) -> str:
    """Hash only inputs actually copied into the image; reject symlinks."""
    files = [root / p for p in (
        "Dockerfile", ".dockerignore", "package.json", "package-lock.json",
        "esbuild.config.mjs", "deploy/entrypoint.sh", "deploy/seccomp_profile.json",
        "tests/vps-integration.test.js",
    )]
    for folder in ("lib", "scripts", "templates"):
        files.extend(p for p in (root / folder).rglob("*") if p.is_file() and
                     (folder != "scripts" or p.suffix == ".js"))
    digest = hashlib.sha256()
    for file in sorted(files):
        if not file.is_file() or file.is_symlink() or not file.resolve().is_relative_to(root):
            raise ValueError(f"Missing or unsafe source file: {file}")
        digest.update(str(file.relative_to(root)).encode() + b"\0")
        digest.update(hashlib.sha256(file.read_bytes()).digest())
    return digest.hexdigest()


def host_checks(root: Path, *, memory=None, disk=None):
    errors = []
    if platform.system() != "Linux":
        errors.append("Linux is required.")
    if platform.machine().lower() not in ("x86_64", "amd64", "aarch64", "arm64"):
        errors.append("Supported host architectures: amd64 and arm64.")
    if memory is None:
        try:
            meminfo = Path("/proc/meminfo").read_text()
            memory = int(next(line.split()[1] for line in meminfo.splitlines()
                              if line.startswith("MemAvailable:"))) * 1024
        except (OSError, StopIteration, ValueError):
            memory = 0
    # cgroup v2 limits may be stricter than system memory.
    try:
        limit = Path("/sys/fs/cgroup/memory.max").read_text().strip()
        if limit != "max":
            used = int(Path("/sys/fs/cgroup/memory.current").read_text())
            memory = min(memory, max(0, int(limit) - used))
    except (OSError, ValueError):
        pass
    if memory < MIN_RAM:
        errors.append(f"Only {memory // MIB} MiB RAM available; need 1536 MiB.")
    if disk is None:
        disk = shutil.disk_usage(root).free
    if disk < MIN_DISK:
        errors.append(f"Only {disk // MIB} MiB free near source; need 5120 MiB.")
    if (os.cpu_count() or 0) < 2:
        errors.append("At least two logical CPUs are recommended and required by this installer.")
    return errors


def docker_info():
    if not shutil.which("docker"):
        raise RuntimeError("Docker CLI not found. Install Docker Engine using your distribution's official instructions.")
    if os.environ.get("DOCKER_HOST") or os.environ.get("DOCKER_CONTEXT"):
        raise RuntimeError("Unset DOCKER_HOST and DOCKER_CONTEXT; remote engines are not supported.")
    context = json.loads(run(["docker", "context", "inspect"], capture=True).stdout)
    endpoint = context[0]["Endpoints"]["docker"]["Host"]
    if not endpoint.startswith("unix://"):
        raise RuntimeError("Refusing a non-local Docker endpoint.")
    info = json.loads(run(["docker", "info", "--format", "{{json .}}"], capture=True).stdout)
    if info.get("OSType") != "linux":
        raise RuntimeError("Docker must use a Linux engine.")
    if info.get("MemTotal", 0) < MIN_RAM or info.get("NCPU", 0) < 2:
        raise RuntimeError("Docker engine needs at least 1.5 GiB RAM and 2 CPUs.")
    docker_root = Path(info["DockerRootDir"])
    # statvfs can work without opening the directory. Fail closed if not accessible.
    try:
        free = shutil.disk_usage(docker_root).free
    except OSError as error:
        raise RuntimeError(f"Cannot verify free space at Docker root {docker_root}: {error}") from error
    if free < MIN_DISK:
        raise RuntimeError("Docker data filesystem needs at least 5 GiB free.")
    return info


@contextlib.contextmanager
def exclusive_lock():
    """Serialize installer and runner executions for this host user."""
    root = Path.home() / ".snapcrawl"
    root.mkdir(mode=0o700, exist_ok=True)
    if root.is_symlink() or root.stat().st_uid != os.getuid() or root.stat().st_mode & 0o077:
        raise RuntimeError("Unsafe ~/.snapcrawl directory; use an owned private directory.")
    fd = os.open(root / "operation.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RuntimeError("Another Snapcrawl installer/job is active for this user.") from error
        yield
    finally:
        os.close(fd)


def inspect_image(tag):
    result = run(["docker", "image", "inspect", tag], capture=True, check=False)
    if result.returncode:
        if "No such image" in result.stderr or "No such object" in result.stderr:
            return None
        raise RuntimeError(result.stderr.strip() or "Unable to inspect Docker image.")
    return json.loads(result.stdout)[0]


def isolated_args(root, name, *, network="none", workspace=None):
    args = [
        "docker", "run", "--rm", "--name", name, "--init", "-i",
        "--network", network, "--read-only", "--cap-drop=ALL",
        "--security-opt=no-new-privileges:true",
        f"--security-opt=seccomp={root / 'deploy/seccomp_profile.json'}",
        "--pids-limit=256", "--memory=1536m", "--memory-swap=1536m", "--cpus=2",
        "--shm-size=256m", "--tmpfs=/tmp:rw,nosuid,nodev,size=512m,mode=1777",
    ]
    if workspace:
        uid, gid = os.getuid(), os.getgid()
        # root invocations keep non-root browser user; workspace must be accessible.
        if uid == 0:
            uid = gid = 1000
        args += ["--user", f"{uid}:{gid}", "--mount",
                 f"type=bind,source={workspace},target=/work", "--workdir", "/work"]
    return args


def job(root, tag, command, *, network="none", workspace=None, timeout=330):
    name = "snapcrawl-job-" + uuid.uuid4().hex
    args = isolated_args(root, name, network=network, workspace=workspace)
    try:
        run([*args, tag, *command], timeout=timeout)
    except (subprocess.TimeoutExpired, KeyboardInterrupt):
        # Only remove the unique container created by this invocation.
        run(["docker", "rm", "-f", name], timeout=30, check=False, capture=True)
        raise


def install(root, tag, digest):
    previous = inspect_image(tag)
    created = None
    try:
        if previous:
            if previous.get("Config", {}).get("Labels", {}).get(LABEL) != digest:
                raise RuntimeError("Existing image tag has an unexpected source label; refusing overwrite.")
        else:
            run(["docker", "build", "--label", f"{LABEL}={digest}", "-t", tag, str(root)], timeout=1800)
            created = inspect_image(tag)
            if not created or created.get("Config", {}).get("Labels", {}).get(LABEL) != digest:
                raise RuntimeError("Build did not create the expected labelled image.")
        job(root, tag, ["self-test"], timeout=270)
        print(f"Verified image: {tag}", file=sys.stderr)
    except BaseException:
        # Delete only our newly created tag if it still points to the same image.
        # Never prune layers, volumes, previous releases or other containers.
        if created:
            current = inspect_image(tag)
            if current and current["Id"] == created["Id"]:
                run(["docker", "image", "rm", tag], check=False, timeout=60)
        raise


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=Path(__file__).resolve().parent.parent)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--install", action="store_true", help="Build and verify the versioned image.")
    mode.add_argument("--dry-run", action="store_true", help="Preview only (default).")
    mode.add_argument("--run", nargs=argparse.REMAINDER, help="Execute Snapcrawl command, must be last.")
    parser.add_argument("--workspace", type=Path, help="Dedicated job folder, not home or project secrets.")
    parser.add_argument("--network", default="none", help="Explicit Docker network for trusted sites (default none).")
    args = parser.parse_args(argv)
    try:
        root = args.source.resolve(strict=True)
        digest = source_digest(root)
        tag = f"snapcrawl-local:{digest[:20]}"
        errors = host_checks(root)
        if args.network in ("host", "container") or args.network.startswith("container:"):
            raise ValueError("Host and shared-container network modes are forbidden.")
        workspace = args.workspace.resolve(strict=True) if args.workspace else None
        if workspace and (not workspace.is_dir() or workspace == Path("/") or workspace == Path.home()
                          or "," in str(workspace)):
            raise ValueError("Use a dedicated job directory (not root/home; no comma).")
        if args.run is not None and (not args.run or not workspace):
            raise ValueError("--run requires a command and --workspace.")
        if args.install and (workspace or args.network != "none"):
            raise ValueError("Installation verification always runs on an isolated network.")
        if args.install or args.run is not None:
            if errors:
                raise RuntimeError("; ".join(errors))
            docker_info()
            with exclusive_lock():
                if args.install:
                    install(root, tag, digest)
                else:
                    previous = inspect_image(tag)
                    if not previous or previous.get("Config", {}).get("Labels", {}).get(LABEL) != digest:
                        raise RuntimeError("Matching image not installed; run --install first.")
                    job(root, tag, args.run, network=args.network, workspace=workspace,
                        timeout=930 if args.run[0] == "mcp" else 330)
        else:
            print("DRY RUN: no files, images, containers or services created.")
            print(f"Host: {platform.system()} {platform.machine()}, image: {tag}")
            print(shlex.join(["docker", "build", "--label", f"{LABEL}={digest}", "-t", tag, str(root)]))
            print(shlex.join([*isolated_args(root, "snapcrawl-verification"), tag, "self-test"]))
            if not shutil.which("docker"):
                errors.append("Docker CLI is not installed.")
            else:
                try:
                    docker_info()
                except (RuntimeError, OSError, subprocess.SubprocessError) as error:
                    errors.append(str(error))
            for error in errors:
                print("BLOCKER:", error, file=sys.stderr)
            return 2 if errors else 0
        return 0
    except (ValueError, RuntimeError, OSError, subprocess.SubprocessError, KeyboardInterrupt) as error:
        print(f"Snapcrawl: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
