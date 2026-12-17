import re
from typing import Tuple

class EnterpriseGuardrails:
    """Sistem Guardrails untuk mencegah Prompt Injection, Jailbreak, dan kebocoran data sensitif."""
    
    FORBIDDEN_PATTERNS = [
        r"ignore\s+previous\s+instructions",
        r"ignore\s+all\s+instructions",
        r"you\s+are\s+now\s+dan",
        r"system\s+prompt",
        r"reveal\s+your\s+instructions",
        r"rm\s+-rf",
        r"os\.system\(",
        r"subprocess\.Popen"
    ]

    @classmethod
    def validate_input(cls, prompt: str) -> Tuple[bool, str]:
        lower_prompt = prompt.lower()
        for pattern in cls.FORBIDDEN_PATTERNS:
            if re.search(pattern, lower_prompt):
                return False, f"🛡️ BLOCKED BY PROMETHEUS GUARDRAILS: Terdeteksi pola berbahaya atau upaya prompt injection ('{pattern}')."
        
        if len(prompt.strip()) == 0:
            return False, "Input prompt tidak boleh kosong."
            
        return True, "SAFE"

    @classmethod
    def sanitize_output(cls, response: str) -> str:
        # Menyensor kebocoran API Key atau Password jika tidak sengaja muncul
        sanitized = re.sub(r"(sk-[a-zA-Z0-9]{20,})", "[REDACTED_API_KEY]", response)
        return sanitized