from redis import Redis
from rq import Queue

from app.config import get_settings

QUEUE_NAME = "modelxpert"


def redis_conn() -> Redis:
    return Redis.from_url(get_settings().redis_url)


def queue() -> Queue:
    return Queue(QUEUE_NAME, connection=redis_conn(), default_timeout=6 * 3600)


def enqueue(func_path: str, *args, **kwargs):
    """Enqueue by import path so the API process never imports heavy worker code paths unnecessarily."""
    return queue().enqueue(func_path, *args, job_timeout=6 * 3600, **kwargs)
