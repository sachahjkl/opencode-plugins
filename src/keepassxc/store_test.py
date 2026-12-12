import fcntl
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import tkinter as tk
from tkinter import ttk

from pykeepass import PyKeePass

module = runpy.run_path("src/keepassxc/store.py")
scope_for = module["scope_for"]
store = module["store"]


class ProjectStore(unittest.TestCase):
    def test_local_dialog(self):
        if os.environ.get("KEEPASSXC_HEADLESS") != "1":
            self.skipTest("Run with xvfb-run.")
        real_tk = tk.Tk
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "dialog.kdbx"
            def window():
                root = real_tk()
                def fill():
                    panel = root.winfo_children()[0]
                    fields = [child for child in panel.winfo_children() if isinstance(child, ttk.Entry)]
                    for field in fields[:2]:
                        field.insert(0,"temporary fixture")
                    next(w for w in panel.winfo_children() if isinstance(w, ttk.Checkbutton)).invoke()
                    panel.winfo_children()[-1].winfo_children()[-1].invoke()
                root.after_idle(fill)
                root.after(30000,root.destroy)
                return root
            with patch.object(tk,"Tk",window):
                status = module["prompt"](path, Path(work), "Generated")
            self.assertEqual(status,"created")
            entry = PyKeePass(path,password="temporary fixture").entries[0]
            self.assertEqual(len(entry.password),43)

    def test_create_and_isolate(self):
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            first = scope_for(folder / "one" / "app")
            second = scope_for(folder / "two" / "app")
            self.assertNotEqual(first, second)
            path = folder / "test.kdbx"
            password = "temporary test password"

            def write(scope, value, creating=False):
                return store(path, scope, "Token", password, value, creating)

            self.assertEqual(write(first, "one", True), "created")
            saved = path.read_bytes()
            self.assertEqual(write(first, "duplicate"), "exists")
            self.assertEqual(write(first, "late", True), "changed")
            self.assertEqual(store(path, first, "Other", "incorrect", "value", False), "locked")
            self.assertEqual(store(path, first, "../escape", password, "value", False), "unavailable")
            self.assertEqual(path.read_bytes(), saved)
            self.assertEqual(write(second, "two"), "created")
            db = PyKeePass(path, password=password)
            self.assertEqual(len(db.entries), 2)
            for scope, value in [(first, "one"), (second, "two")]:
                entry = db.find_entries(path=["Projects", scope, "Token"], first=True)
                self.assertEqual(entry.password, value)
                check = subprocess.run(
                    ["keepassxc-cli", "ls", "-q", str(path), f"/Projects/{scope}"],
                    input=password+"\n", text=True, capture_output=True, timeout=30
                )
                self.assertEqual(check.returncode, 0)
                self.assertIn("Token", check.stdout)
            self.assertEqual(path.stat().st_mode & 0o077, 0)
            self.assertEqual(list(folder.iterdir()), [path])

    def test_busy(self):
        with tempfile.TemporaryDirectory() as work:
            fd = os.open(work, os.O_DIRECTORY)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX)
                path = Path(work) / "test.kdbx"
                self.assertEqual(store(path, "app", "Name", "sample", "test", True), "busy")
                self.assertFalse(path.exists())
            finally:
                os.close(fd)


if __name__ == "__main__":
    os.umask(0o077)
    unittest.main()
