import subprocess
import tempfile
import os

class SecureCodeSandbox:
    """Menjalankan kode Python secara terisolasi menggunakan sub-process sementara dengan timeout 10 detik."""
    
    @staticmethod
    def run_python(code: str, timeout: int = 10) -> dict:
        with tempfile.NamedTemporaryFile(mode="w", suffix=".py", delete=False, encoding="utf-8") as tmp_file:
            tmp_file.write(code)
            tmp_path = tmp_file.name

        try:
            result = subprocess.run(
                ["python", tmp_path],
                capture_output=True,
                text=True,
                timeout=timeout
            )
            success = (result.returncode == 0)
            output = result.stdout if success else result.stderr
            return {
                "success": success,
                "output": output.strip(),
                "exit_code": result.returncode
            }
        except subprocess.TimeoutExpired:
            return {
                "success": False,
                "output": f"⏳ TIMEOUT ERROR: Eksekusi kode dihentikan paksa karena melebihi batas {timeout} detik.",
                "exit_code": -1
            }
        except Exception as e:
            return {
                "success": False,
                "output": f"❌ SYSTEM SANDBOX ERROR: {str(e)}",
                "exit_code": -1
            }
        finally:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)