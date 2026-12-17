import io
import contextlib

def execute_python_code(code_string: str) -> tuple[bool, str]:
    output_buffer = io.StringIO()
    try:
        with contextlib.redirect_stdout(output_buffer):
            exec(code_string, {})
        return True, output_buffer.getvalue()
    except Exception as e:
        return False, f"❌ ERROR EKSEKUSI:\n{str(e)}"