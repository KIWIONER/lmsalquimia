
import pytest
from fastapi.testclient import TestClient

from main import app
from schemas.quiz import QuizGenerationRequest, QuizQuestion
from services.quiz_service import generate_adaptive_quiz

client = TestClient(app)

def test_health_check():
    response = client.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "healthy"
    assert "quiz_generator" in data["modules"]

def test_quiz_schema_validation():
    # Valid question
    q = QuizQuestion(
        id="q1",
        text="¿Cuál es el valor del gasto basal?",
        options=["Opción A", "Opción B", "Opción C", "Opción D"],
        correctAnswer=1,
        rationale="Explicación clínica detallada.",
        hint="Pista de estudio."
    )
    assert q.correctAnswer == 1
    assert len(q.options) == 4

@pytest.mark.asyncio
async def test_quiz_generation_service():
    from schemas.llm import LLMRouterResponse
    from services.quiz_service import LLMQuizPayload

    class _MockQuizRouter:
        async def generate(self, req, response_schema=None):
            assert response_schema is LLMQuizPayload
            questions = [
                {
                    "id": f"llm-q-{i + 1}",
                    "text": f"Según el texto sobre nutrición clínica, ¿qué afirmación es correcta en el punto {i + 1}?",
                    "options": [
                        "Los macronutrientes aportan energía y sustratos estructurales.",
                        "Los macronutrientes solo regulan el pH gástrico.",
                        "Los macronutrientes inhiben la digestión enzimática.",
                        "Los macronutrientes carecen de función plástica.",
                    ],
                    "correctAnswer": 0,
                    "rationale": "Los macronutrientes cubren requerimientos energéticos y estructurales.",
                    "hint": "Piensa en el papel metabólico principal.",
                }
                for i in range(5)
            ]
            return LLMRouterResponse(
                content="{}",
                parsed_json={"questions": questions},
                provider="mock",
                model="mock-quiz-1",
                schema_valid=True,
            )

    req = QuizGenerationRequest(
        tenant_id="tenant-test",
        topics=["alimentacion-equilibrada"],
        difficulty=6,
        numQuestions=5,
        mode="practice",
    )
    res = await generate_adaptive_quiz(
        req,
        router=_MockQuizRouter(),
        cards_override=[{"titulo": "Macronutrientes", "contenido": "Aportan energía y sustratos estructurales."}],
    )
    assert res.success is True
    assert res.source == "llm_router:mock"
    assert len(res.questions) == 5
    for q in res.questions:
        assert len(q.options) == 4
        assert 0 <= q.correctAnswer <= 3
        assert len(q.rationale) > 10
        assert not q.id.startswith("fb-")
