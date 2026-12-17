from sqlalchemy import Column, Integer, String, Text, DateTime, Float
from sqlalchemy.ext.declarative import declarative_base
from datetime import datetime

Base = declarative_base()

class AuditLog(Base):
    __tablename__ = "audit_logs"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(String(100), index=True)
    agent_used = Column(String(50))
    prompt = Column(Text)
    response = Column(Text)
    latency_sec = Column(Float)
    tokens_per_sec = Column(Float)
    created_at = Column(DateTime, default=datetime.utcnow)

class DocumentIndex(Base):
    __tablename__ = "document_indexes"
    id = Column(Integer, primary_key=True, index=True)
    filename = Column(String(255))
    total_chunks = Column(Integer)
    uploaded_at = Column(DateTime, default=datetime.utcnow) 