"""Local create-only KeePassXC companion. Only public labels cross the plugin boundary."""

import fcntl
import hashlib
import io
import os
from pathlib import Path
import re
import resource
import secrets
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

from pykeepass import PyKeePass, create_database
from pykeepass.exceptions import CredentialsError
from pykeepass.kdbx_parsing.kdbx4 import kdf_uuids


def scope_for(directory):
    base = re.sub(r"[^a-zA-Z0-9._-]+", "-", directory.name)[:48] or "root"
    digest = hashlib.sha256(os.fsencode(directory)).hexdigest()[:16]
    return f"{base}-{digest}"


def new_database(password):
    db = create_database(io.BytesIO(), password=password)
    params = db.kdbx.header.value.dynamic_header.kdf_parameters.data.dict
    params["$UUID"].value = kdf_uuids["argon2id"]
    params["M"].value = 64 * 1024**2
    params["I"].value = 14
    params["P"].value = 2
    params["V"].value = 19
    return db


def group(db, scope):
    parent = db.root_group
    for name in ("Projects", scope):
        matches = [g for g in parent.subgroups if (g.name or "").casefold() == name.casefold()]
        if len(matches) > 1 or (matches and matches[0] == db.recyclebin_group):
            raise ValueError("Ambiguous group")
        parent = matches[0] if matches else db.add_group(parent, name)
    return parent


def store(path, scope, name, password, value, creating):
    if not password or not value or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_.-]{0,63}", name):
        return "unavailable"
    # Lock the directory inode across atomic replacements, without syncing a lock file.
    fd = os.open(path.parent, os.O_DIRECTORY)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return "busy"
        if path.is_symlink() or path.exists() == creating:
            return "changed"
        original = None if creating else path.read_bytes()
        db = new_database(password) if creating else PyKeePass(io.BytesIO(original), password=password)
        target = group(db, scope)
        if any((e.title or "").casefold() == name.casefold() for e in target.entries):
            return "exists"
        entry = db.add_entry(target, name, "", value)
        with tempfile.TemporaryDirectory(dir=path.parent, prefix=".syncthing.keepassxc-", suffix=".tmp") as work:
            stage = Path(work) / "new.kdbx"
            with stage.open("xb") as stream:
                db.save(stream)
                stream.flush()
                os.fsync(stream.fileno())
            check = PyKeePass(stage, password=password)
            if creating and check.kdbx.header.value.dynamic_header.kdf_parameters.data.dict["$UUID"].value != kdf_uuids["argon2id"]:
                return "unavailable"
            saved = check.find_entries(uuid=entry.uuid, first=True)
            if not saved or saved.group.uuid != target.uuid or saved.password != value or saved.title != name:
                return "unavailable"
            if creating:
                os.link(stage, path)
            else:
                if path.is_symlink() or path.read_bytes() != original:
                    return "changed"
                os.replace(stage, path)
            os.fsync(fd)
        return "created"
    except CredentialsError:
        return "locked"
    finally:
        os.close(fd)


def prompt(path, directory, name):
    import tkinter as tk
    from tkinter import ttk

    creating = not path.exists()
    scope = scope_for(directory)
    root = tk.Tk()
    root.title("Project secrets")
    root.resizable(False, False)
    panel = ttk.Frame(root, padding=18)
    panel.pack()
    result = "cancelled"
    executor = ThreadPoolExecutor(max_workers=1)

    def label(text):
        ttk.Label(panel, text=text, wraplength=480).pack(anchor="w", pady=(6, 2))

    def field(text):
        label(text)
        box = ttk.Entry(panel, show="•", width=48, exportselection=False)
        box.pack(fill="x")
        return box

    label(str(directory))
    label(f"Projects.kdbx → Projects → {scope} → {name}")
    master = field("Choose a new database password" if creating else "Projects.kdbx password")
    confirm = field("Confirm database password") if creating else None
    value = field("Secret value")
    generate = tk.BooleanVar()
    toggle = ttk.Checkbutton(panel, text="Generate a random 256-bit secret", variable=generate,
                             command=lambda: value.configure(state="disabled" if generate.get() else "normal"))
    toggle.pack(anchor="w", pady=6)
    message = ttk.Label(panel, text="")
    message.pack(anchor="w")
    buttons = ttk.Frame(panel)
    buttons.pack(fill="x")
    cancel = ttk.Button(buttons, text="Cancel", command=root.destroy)
    cancel.pack(side="left")

    def finished(future):
        nonlocal result
        if not future.done():
            root.after(100, finished, future)
            return
        result = "unavailable" if future.exception() else future.result()
        root.destroy()

    def submit():
        password = master.get()
        if not password or (creating and (password != confirm.get() or len(password) < 12)):
            message.configure(text="Use at least 12 characters and confirm." if creating else "Enter the database password.")
            return
        secret = secrets.token_urlsafe(32) if generate.get() else value.get()
        if not secret:
            message.configure(text="Enter a value or select generation.")
            return
        for widget in (master, confirm, value, toggle, save, cancel):
            if widget is not None:
                widget.configure(state="disabled")
        root.protocol("WM_DELETE_WINDOW", lambda: None)
        message.configure(text="Saving and verifying…")
        finished(executor.submit(store, path, scope, name, password, secret, creating))

    save = ttk.Button(buttons, text="Create database and save" if creating else "Save", command=submit)
    save.pack(side="right")
    master.focus_set()
    root.mainloop()
    executor.shutdown()
    return result


def main():
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    if len(sys.argv) != 3 or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_.-]{0,63}", sys.argv[2]):
        return "unavailable"
    directory = Path(sys.argv[1]).resolve(strict=True)
    if not directory.is_dir() or not str(directory).isprintable():
        return "unavailable"
    path = Path.home() / "Documents/ProjectSecrets/Projects.kdbx"
    if not path.parent.is_dir() or path.is_symlink():
        return "unavailable"
    return prompt(path, directory, sys.argv[2])


if __name__ == "__main__":
    try:
        print(main())
    except Exception:
        print("unavailable")
