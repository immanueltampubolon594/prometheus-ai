import os
from celery import Celery
from graph.swarm_graph import build_prometheus_swarm

REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")
celery_app = Celery("prometheus_swarm", broker=REDIS_URL, backend=REDIS_URL)

@celery_app.task(name="execute_autonomous_swarm")
def execute_autonomous_swarm(task_description: str):
    swarm = build_prometheus_swarm()
    initial_state = {
        "task": task_description,
        "code": "",
        "sandbox_output": "",
        "is_success": False,
        "iterations": 0,
        "logs": ["🚀 Memulai Autonomous Multi-Agent Swarm..."]
    }
    final_state = swarm.invoke(initial_state)
    return final_state