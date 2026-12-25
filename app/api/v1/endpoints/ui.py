"""Dashboard UI root endpoint serving the single-page frontend."""

from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, HTMLResponse

STATIC_DIR = Path(__file__).resolve().parents[3] / "static"

router = APIRouter(include_in_schema=False)


@router.get("/")
async def serve_dashboard(request: Request) -> HTMLResponse:
    """Serve the web dashboard entrypoint HTML reflecting docs availability."""
    html = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
    if not request.app.state.settings.docs_enabled:
        html = html.replace('data-docs="true"', 'data-docs="false"', 1)
    return HTMLResponse(content=html, media_type="text/html; charset=utf-8")


@router.get("/favicon.ico")
async def serve_favicon() -> FileResponse:
    """Serve the Cloud Line SVG icon for browsers requesting /favicon.ico."""
    return FileResponse(
        STATIC_DIR / "favicon.svg",
        media_type="image/svg+xml",
    )
