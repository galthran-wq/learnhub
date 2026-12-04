"""Account admin CLI.

python -m learnhub.admin set-password [--password-stdin]
python -m learnhub.admin totp-setup [--secret BASE32]     prints an otpauth:// URI for an authenticator app
python -m learnhub.admin totp-disable
python -m learnhub.admin sessions
python -m learnhub.admin revoke SESSION_ID
python -m learnhub.admin sandbox-check [PROJECT]                runs `uname -a` in the bash tool's sandbox
"""

import argparse
import getpass
import sys

from .auth import AuthStore
from .config import get_settings


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="python -m learnhub.admin")
    sub = p.add_subparsers(dest="cmd", required=True)
    sp = sub.add_parser("set-password")
    sp.add_argument("--password-stdin", action="store_true", help="read the password from stdin")
    tp = sub.add_parser("totp-setup")
    tp.add_argument("--secret", help="use this base32 secret instead of a new random one")
    sub.add_parser("totp-disable")
    sub.add_parser("sessions")
    rp = sub.add_parser("revoke")
    rp.add_argument("session_id")
    sc = sub.add_parser("sandbox-check")
    sc.add_argument("project", nargs="?", help="mount this project (default: the first one)")
    a = p.parse_args(argv)

    if a.cmd == "sandbox-check":
        return sandbox_check(a.project)
    store = AuthStore(get_settings())
    if a.cmd == "set-password":
        if a.password_stdin:
            pw = sys.stdin.readline().rstrip("\n")
        else:
            pw = getpass.getpass("New password: ")
            if getpass.getpass("Again: ") != pw:
                print("passwords differ", file=sys.stderr)
                return 1
        store.set_password(pw)
        print("password set")
    elif a.cmd == "totp-setup":
        secret = store.set_totp(a.secret)
        print(store.otpauth_uri(secret))
    elif a.cmd == "totp-disable":
        acc = store.account() or {}
        acc.pop("totp_secret", None)
        store._save_account(acc)
        print("TOTP disabled")
    elif a.cmd == "sessions":
        for s in store.list_sessions():
            d = s.public()
            print(f"{d['id']}  {d['kind']:7}  {d['last_seen']}  {d['name']}")
    elif a.cmd == "revoke":
        print("revoked" if store.revoke(a.session_id) else "no such session")
    return 0


def sandbox_check(project: str | None) -> int:
    """Run `uname -a; id` in the sandbox the `bash` tool uses (gVisor reports its own kernel)."""
    import asyncio

    from .tutor.sandbox import Sandbox, SandboxUnavailable

    s = get_settings()
    projects = sorted(p.name for p in s.repos_dir.iterdir() if (p / ".git").is_dir()) if s.repos_dir.is_dir() else []
    project = project or (projects[0] if projects else None)
    if project is None:
        print("no project to mount; create one first", file=sys.stderr)
        return 1
    try:
        r = asyncio.run(Sandbox(s).run(project, s.repos_dir / project, "uname -a; id; ls /work | head -5"))
    except SandboxUnavailable as e:
        print(f"sandbox unavailable: {e}", file=sys.stderr)
        return 1
    print(f"runtime {s.sandbox_runtime}, image {s.sandbox_image}, exit {r.exit_code}\n{r.output}")
    return 0 if r.exit_code == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
