from __future__ import annotations

"""License and secure-gateway client for the Lingvanex-only release.

The desktop app deliberately never receives the Lingvanex provider key.  A
LensTranslate gateway verifies the subscriber and device first, then performs
the provider call server-side.  That keeps the provider key and plan limits
out of an installable Windows executable.
"""

from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
import platform
import uuid
from pathlib import Path
from typing import Any, Callable, Mapping
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from .config import AppSettings


GATEWAY_TIMEOUT_SECONDS = 20


class LicenseError(RuntimeError):
    """A user-safe error returned by the LensTranslate license gateway."""


@dataclass(frozen=True)
class LicenseStatus:
    active: bool = False
    plan: str = ""
    character_limit: int = 0
    characters_used: int = 0
    device_limit: int = 2
    devices_active: int = 0
    checked_at: str = ""
    message: str = "Activate your LensTranslate license to translate."

    @classmethod
    def from_payload(cls, payload: Mapping[str, Any]) -> "LicenseStatus":
        source = payload.get("license")
        data = source if isinstance(source, Mapping) else payload
        raw_status = str(data.get("status", "")).strip().lower()
        active = _as_bool(data.get("active", raw_status in {"active", "trial"}))
        return cls(
            active=active,
            plan=str(data.get("plan", data.get("planName", ""))).strip(),
            character_limit=_as_int(data.get("characterLimit", data.get("character_limit", 0))),
            characters_used=_as_int(data.get("charactersUsed", data.get("characters_used", 0))),
            device_limit=max(1, _as_int(data.get("deviceLimit", data.get("device_limit", 2)))),
            devices_active=max(0, _as_int(data.get("devicesActive", data.get("devices_active", 0)))),
            checked_at=str(data.get("checkedAt", data.get("checked_at", ""))).strip() or _utc_now(),
            message=str(payload.get("message", data.get("message", ""))).strip()
            or ("License active" if active else "Activate your LensTranslate license to translate."),
        )

    @classmethod
    def from_settings(cls, settings: AppSettings) -> "LicenseStatus":
        active = bool(settings.license_active and settings.license_plan)
        return cls(
            active=active,
            plan=settings.license_plan,
            character_limit=settings.license_character_limit,
            characters_used=settings.license_characters_used,
            device_limit=settings.license_device_limit,
            devices_active=settings.license_devices_active,
            checked_at=settings.license_checked_at,
            message="License active" if active else "Activate your LensTranslate license to translate.",
        )

    def apply_to(self, settings: AppSettings) -> None:
        settings.license_active = self.active
        settings.license_plan = self.plan
        settings.license_character_limit = self.character_limit
        settings.license_characters_used = self.characters_used
        settings.license_device_limit = self.device_limit
        settings.license_devices_active = self.devices_active
        settings.license_checked_at = self.checked_at or _utc_now()
        settings.save()

    @property
    def usage_label(self) -> str:
        if not self.active:
            return "ACTIVATE"
        if self.character_limit <= 0:
            return (self.plan or "LICENSED").upper()
        return f"{(self.plan or 'LICENSED').upper()} {self.characters_used:,}/{self.character_limit:,}"


@dataclass(frozen=True)
class TranslationResponse:
    translations: tuple[str, ...]
    license_status: LicenseStatus


class CredentialStore:
    """Keep the short-lived device token in Windows Credential Manager.

    `keyring` is intentionally optional for source-only tests.  If a machine
    has no secure credential backend, the token remains memory-only rather
    than being written into settings.json beside ordinary preferences.
    """

    SERVICE = "LensTranslate"
    TOKEN_ACCOUNT = "license-device-token"

    def __init__(self) -> None:
        self._memory_token = ""
        try:
            import keyring  # type: ignore[import-not-found]

            self._keyring = keyring
        except Exception:
            self._keyring = None

    def get_token(self) -> str:
        if self._keyring is not None:
            try:
                return str(self._keyring.get_password(self.SERVICE, self.TOKEN_ACCOUNT) or "")
            except Exception:
                pass
        return self._memory_token

    def set_token(self, token: str) -> None:
        self._memory_token = token
        if self._keyring is not None:
            try:
                self._keyring.set_password(self.SERVICE, self.TOKEN_ACCOUNT, token)
            except Exception:
                # A locked or unavailable credential store must not prevent a
                # current paid session from running.
                pass

    def clear_token(self) -> None:
        self._memory_token = ""
        if self._keyring is not None:
            try:
                self._keyring.delete_password(self.SERVICE, self.TOKEN_ACCOUNT)
            except Exception:
                pass


class LensTranslateGatewayClient:
    """The desktop-facing contract for the licensed Lingvanex gateway."""

    def __init__(
        self,
        settings: AppSettings,
        credential_store: CredentialStore | None = None,
        opener: Callable[..., Any] = urlopen,
        device_id: str | None = None,
    ) -> None:
        self.settings = settings
        self._credentials = credential_store or CredentialStore()
        self._opener = opener
        self._device_id = device_id or stable_device_id()

    @property
    def is_configured(self) -> bool:
        return bool(self.settings.gateway_url.strip())

    def current_status(self) -> LicenseStatus:
        return LicenseStatus.from_settings(self.settings)

    def activate(self, license_key: str, email: str = "") -> LicenseStatus:
        key = license_key.strip()
        if not key:
            raise LicenseError("Enter the license key sent after checkout.")
        payload = {
            "licenseKey": key,
            "email": email.strip(),
            "deviceId": self._device_id,
            "deviceName": f"{platform.system()} {platform.release()}".strip(),
            "app": "LensTranslate Windows",
        }
        response = self._post_json("/v1/licenses/activate", payload)
        token = _first_text(response, "deviceToken", "accessToken", "token")
        if not token:
            raise LicenseError("The license service did not return a device token. Please try again.")
        self._credentials.set_token(token)
        status = LicenseStatus.from_payload(response)
        if not status.active:
            raise LicenseError(status.message or "This license is not active.")
        self.settings.license_email = email.strip()
        status.apply_to(self.settings)
        return status

    def sign_out_this_device(self) -> None:
        token = self._credentials.get_token()
        if token and self.is_configured:
            try:
                self._post_json("/v1/licenses/deactivate", {"deviceId": self._device_id}, token)
            except LicenseError:
                # Local sign-out still protects the next app launch when the
                # network is temporarily unavailable.
                pass
        self._credentials.clear_token()
        LicenseStatus().apply_to(self.settings)

    def translate_texts(self, texts: list[str], source_code: str, target_code: str) -> TranslationResponse:
        if not texts:
            return TranslationResponse((), self.current_status())
        if not self.is_configured:
            raise LicenseError(
                "LensTranslate launch service is not configured. The release must set LENS_TRANSLATE_GATEWAY_URL."
            )
        token = self._credentials.get_token()
        if not token:
            raise LicenseError("Activate your LensTranslate license before starting live translation.")

        response = self._post_json(
            "/v1/translate",
            {
                "provider": "lingvanex",
                "sourceLanguage": source_code,
                "targetLanguage": target_code,
                "texts": texts,
                "deviceId": self._device_id,
            },
            token,
        )
        raw_translations = response.get("translations", response.get("result", ()))
        if isinstance(raw_translations, str):
            translations = (raw_translations,)
        elif isinstance(raw_translations, list):
            translations = tuple(str(value).strip() for value in raw_translations)
        else:
            translations = ()
        if len(translations) != len(texts):
            raise LicenseError("The licensed translation service returned an incomplete response. Please try again.")

        status = LicenseStatus.from_payload(response)
        if not status.active:
            raise LicenseError(status.message or "Your LensTranslate license is no longer active.")
        return TranslationResponse(translations, status)

    def _post_json(self, path: str, payload: Mapping[str, Any], token: str = "") -> dict[str, Any]:
        base_url = self.settings.gateway_url.strip().rstrip("/")
        if not base_url:
            raise LicenseError("LensTranslate launch service is not configured.")
        headers = {"Accept": "application/json", "Content-Type": "application/json"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        request = Request(
            f"{base_url}{path}",
            data=json.dumps(payload, separators=(",", ":")).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with self._opener(request, timeout=GATEWAY_TIMEOUT_SECONDS) as response:
                raw = response.read().decode("utf-8")
        except HTTPError as exc:
            detail = _http_detail(exc)
            if exc.code in {401, 403}:
                raise LicenseError(detail or "This device is not authorized for LensTranslate.") from exc
            raise LicenseError(detail or f"The license service returned HTTP {exc.code}.") from exc
        except (URLError, TimeoutError, OSError) as exc:
            raise LicenseError("Could not reach the LensTranslate license service. Check your connection and try again.") from exc
        try:
            decoded = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise LicenseError("The LensTranslate license service returned an invalid response.") from exc
        if not isinstance(decoded, dict):
            raise LicenseError("The LensTranslate license service returned an invalid response.")
        if decoded.get("error"):
            raise LicenseError(str(decoded["error"]))
        return decoded


def stable_device_id() -> str:
    """Return a stable, privacy-preserving Windows device fingerprint.

    The app keeps a random installation ID locally, then combines it with the
    Windows MachineGuid before hashing. Copying device_id.txt to a different PC
    therefore does not reproduce the same LensTranslate device fingerprint.
    Only the final SHA-256 value is sent to the licensing service.
    """
    app_dir = Path.home() / ".lens_translate"
    install_file = app_dir / "device_id.txt"

    install_id = ""
    try:
        if install_file.exists():
            stored = install_file.read_text(encoding="utf-8").strip()
            if 16 <= len(stored) <= 256:
                install_id = stored
    except OSError:
        pass

    if not install_id:
        install_id = uuid.uuid4().hex
        try:
            app_dir.mkdir(parents=True, exist_ok=True)
            temporary = install_file.with_suffix(".tmp")
            temporary.write_text(install_id, encoding="utf-8")
            temporary.replace(install_file)
        except OSError:
            pass

    machine_guid = ""
    if platform.system().lower() == "windows":
        try:
            import winreg

            access = winreg.KEY_READ
            try:
                access |= winreg.KEY_WOW64_64KEY
            except AttributeError:
                pass
            with winreg.OpenKey(
                winreg.HKEY_LOCAL_MACHINE,
                r"SOFTWARE\Microsoft\Cryptography",
                0,
                access,
            ) as key:
                machine_guid = str(winreg.QueryValueEx(key, "MachineGuid")[0]).strip()
        except Exception:
            machine_guid = ""

    material = "|".join(("LensTranslate", machine_guid or platform.node(), install_id))
    return hashlib.sha256(material.encode("utf-8", errors="ignore")).hexdigest()


def _as_int(value: Any) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def _as_bool(value: Any) -> bool:
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "active", "trial"}
    return bool(value)


def _first_text(payload: Mapping[str, Any], *keys: str) -> str:
    for key in keys:
        value = payload.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def _http_detail(error: HTTPError) -> str:
    try:
        raw = error.read().decode("utf-8")
        payload = json.loads(raw)
        if isinstance(payload, dict):
            return str(payload.get("error", payload.get("message", ""))).strip()
    except Exception:
        pass
    return ""


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()
