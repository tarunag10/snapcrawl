import importlib.util
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

root = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("installer", root / "deploy/install-vps.py")
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class InstallerTests(unittest.TestCase):
    def test_hash_stable(self):
        self.assertEqual(installer.source_digest(root), installer.source_digest(root))
        self.assertEqual(len(installer.source_digest(root)), 64)

    def test_resource_failure(self):
        errors = installer.host_checks(root, memory=0, disk=0)
        self.assertTrue(any("RAM" in e for e in errors))
        self.assertTrue(any("free" in e for e in errors))

    def test_private_flags(self):
        args = installer.isolated_args(root, "test")
        self.assertIn("--read-only", args)
        self.assertIn("--network", args)
        self.assertEqual(args[args.index("--network") + 1], "none")
        self.assertIn("--cap-drop=ALL", args)
        self.assertNotIn("--privileged", args)
        self.assertNotIn("-p", args)

    def test_dry_run_never_invokes_build(self):
        with patch.object(installer, "host_checks", return_value=[]), patch.object(installer.shutil, "which", return_value=None), patch.object(installer, "run") as run:
            self.assertEqual(installer.main(["--source", str(root), "--dry-run"]), 2)
            run.assert_not_called()

    def test_failed_verification_removes_only_new_tag(self):
        image = {"Id": "sha256:abc", "Config": {"Labels": {installer.LABEL: "source"}}}
        with patch.object(installer, "inspect_image", side_effect=[None, image, image]), patch.object(installer, "job", side_effect=subprocess.CalledProcessError(1, "test")), patch.object(installer, "run") as run:
            with self.assertRaises(subprocess.CalledProcessError):
                installer.install(root, "snapcrawl-local:test", "source")
            self.assertEqual(run.call_args_list[-1].args[0], ["docker", "image", "rm", "snapcrawl-local:test"])

    def test_failed_verification_preserves_existing_tag(self):
        image = {"Id": "sha256:abc", "Config": {"Labels": {installer.LABEL: "source"}}}
        with patch.object(installer, "inspect_image", return_value=image), patch.object(installer, "job", side_effect=subprocess.CalledProcessError(1, "test")), patch.object(installer, "run") as run:
            with self.assertRaises(subprocess.CalledProcessError):
                installer.install(root, "snapcrawl-local:test", "source")
            run.assert_not_called()

    def test_timeout_removes_only_own_container(self):
        with patch.object(installer, "run", side_effect=[subprocess.TimeoutExpired("test", 1), None]) as run:
            with self.assertRaises(subprocess.TimeoutExpired):
                installer.job(root, "tag", ["self-test"], timeout=1)
            first, cleanup = [c.args[0] for c in run.call_args_list]
            self.assertEqual(cleanup, ["docker", "rm", "-f", first[first.index("--name")+1]])

if __name__ == "__main__":
    unittest.main()
