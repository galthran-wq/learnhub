"""Account admin CLI.

python -m learnhub.admin set-password [--password-stdin]
python -m learnhub.admin totp-setup [--secret BASE32]     prints an otpauth:// URI for an authenticator app
python -m learnhub.admin totp-disable
python -m learnhub.admin sessions
python -m learnhub.admin revoke SESSION_ID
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
    a = p.parse_args(argv)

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


if __name__ == "__main__":
    sys.exit(main())
