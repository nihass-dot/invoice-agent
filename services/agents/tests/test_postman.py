"""The Postman collection (docs/postman) is a second description of the API: send its own requests, so it cannot drift."""

import hashlib
import json
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from .conftest import TOKEN

FOLDER = Path(__file__).resolve().parents[3] / "docs" / "postman"


def collection() -> dict[str, Any]:
    loaded: dict[str, Any] = json.loads((FOLDER / "approval-desk.postman_collection.json").read_text(encoding="utf-8"))
    return loaded


def send(client: TestClient, name: str) -> Any:
    """Sends the named request the way Postman would, with `agentToken` set."""
    request = next(item["request"] for item in collection()["item"] if item["name"] == name)
    path = request["url"].removeprefix("{{agentUrl}}")
    headers = {}
    if "auth" in request:
        assert request["auth"]["bearer"][0]["value"] == "{{agentToken}}"
        headers["Authorization"] = f"Bearer {TOKEN}"
    data, files = {}, {}
    for part in request.get("body", {}).get("formdata", []):
        if part["type"] == "file":
            files[part["key"]] = (part["src"], (FOLDER / part["src"]).read_bytes(), part["contentType"])
        else:
            data[part["key"]] = part["value"]
    return client.request(request["method"], path, headers=headers, data=data or None, files=files or None)


def test_the_health_request_works(client: TestClient) -> None:
    response = send(client, "Health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_the_extract_request_works_with_the_sample_image(client: TestClient) -> None:
    response = send(client, "Extract invoice")
    assert response.status_code == 200, response.text
    assert {"fields", "confidence", "problems", "provenance"} <= response.json().keys()


def test_the_collection_covers_every_route_and_holds_no_token(client: TestClient) -> None:
    shown = {item["request"]["url"].removeprefix("{{agentUrl}}") for item in collection()["item"]}
    served = {route.path for route in client.app.routes}  # type: ignore[attr-defined]
    assert shown == served
    variables = {variable["key"]: variable["value"] for variable in collection()["variable"]}
    assert variables["agentToken"] == ""


def test_the_sample_hash_in_the_collection_is_the_file_s_own() -> None:
    digest = hashlib.sha256((FOLDER / "sample-invoice.png").read_bytes()).hexdigest()
    assert digest in json.dumps(collection())
