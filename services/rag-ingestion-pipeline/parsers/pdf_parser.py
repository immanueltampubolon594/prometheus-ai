import fitz 
from typing import List, Dict

class EnterprisePDFParser:
    """Parser PDF tingkat lanjut untuk dokumen korporat (Audit Report / Legal Contract)."""
    @staticmethod
    def parse(pdf_path: str) -> List[Dict]:
        doc = fitz.open(pdf_path)
        pages = []
        for i, page in enumerate(doc):
            text = page.get_text("text")
            # Ekstraksi metadata halaman untuk akurasi sitasi
            pages.append({
                "page_num": i + 1,
                "text": text,
                "metadata": {"source": pdf_path, "page": i + 1}
            })
        return pages