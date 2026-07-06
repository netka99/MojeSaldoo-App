import pytest
from django.core.cache import cache


@pytest.fixture(autouse=True)
def clear_cache():
    """Reset throttle counters so rate limits don't leak between tests."""
    cache.clear()
    yield
    cache.clear()
