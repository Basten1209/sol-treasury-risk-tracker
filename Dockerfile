# Pipeline image. Used by the persistent SOL spot collector:
#   docker compose --profile collector up -d --build
# Secrets come from the environment at run time; .env is never copied in.
FROM python:3.12.15-slim-bookworm
COPY --from=ghcr.io/astral-sh/uv:0.11.19 /uv /uvx /bin/

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never PYTHONUNBUFFERED=1

COPY pyproject.toml uv.lock .python-version README.md ./
RUN uv sync --frozen --no-dev --no-install-project

COPY pipeline ./pipeline
COPY config ./config
COPY db ./db
RUN uv sync --frozen --no-dev

ENV PATH="/app/.venv/bin:$PATH"
CMD ["datrisk", "collect-spot"]
