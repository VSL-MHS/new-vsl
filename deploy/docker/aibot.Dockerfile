# VSL AI bot (FastAPI). Same start command as the live pm2 app, but listening on
# the container network so the admin backend can reach it at http://aibot:8000.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY . .
RUN rm -f .env .env.* && useradd -r -u 10001 bot && chown -R bot /app
USER bot

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
