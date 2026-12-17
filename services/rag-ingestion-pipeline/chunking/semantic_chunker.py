from typing import List, Dict

class EnterpriseChunker:
    @staticmethod
    def chunk_pages(pages: List[Dict], chunk_size: int = 800, overlap: int = 150) -> List[Dict]:
        chunks = []
        for page_data in pages:
            text = page_data["content"]
            start = 0
            while start < len(text):
                end = start + chunk_size
                chunk_text = text[start:end]
                chunks.append({
                    "filename": page_data["filename"],
                    "page": page_data["page"],
                    "text": chunk_text
                })
                start += (chunk_size - overlap)
        return chunks