// O cliente do Gemini que o classificador usa (#58). Não importa o SDK: recebe a classe GoogleGenAI por
// parâmetro. Só o scripts/classificar.mjs carrega o SDK, e só quando existe chave; nos testes entra uma classe
// falsa. Assim nenhum teste toca a rede, e trocar de provedor é escrever outro arquivo com o mesmo `gerar`.

export const MODELO_PADRAO = "gemini-3.8-flash";
// Usado só quando o principal está sobrecarregado (decisão 48). Em 21/11/2026, com as mesmas 30 siglas do teste,
// ele barrou as 12 de fora da UnB e aceitou as 12 da UnB.
export const MODELO_RESERVA = "gemini-3.5-flash-lite";

// Sobrecarga (503) é momentânea e do modelo: a reserva assume até o fim da rodada (decisão 48).
const SOBRECARGA = /"code":\s*503|\b503\b|UNAVAILABLE|high demand/i;
// Cota esgotada (429) ou chave recusada (chave inválida, 401, 403, conta suspensa): todo pedido seguinte daria o
// mesmo erro. A rodada para ali, sem trocar de modelo e sem tentar termo a termo (decisão 61, que substitui a 49:
// trocar de modelo quando a cota acaba contorna o limite, e os termos da API do Google proíbem isso).
const ENCERRA_A_RODADA =
  /"code":\s*(429|401|403)|\b(429|401|403)\b|RESOURCE_EXHAUSTED|exceeded your current quota|Resource has been exhausted|Too Many Requests|UNAUTHENTICATED|PERMISSION_DENIED|ACCOUNT_STATE_INVALID|API key not valid|API_KEY_INVALID/i;

const textoDoErro = (erro) => String(erro?.message ?? erro);

export function deveEncerrarRodada(erro) {
  if (erro === undefined || erro === null) return false;
  return ENCERRA_A_RODADA.test(textoDoErro(erro));
}

export function deveUsarReserva(erro) {
  if (erro === undefined || erro === null || deveEncerrarRodada(erro)) return false;
  return SOBRECARGA.test(textoDoErro(erro));
}

// Marca o erro para o classificador parar de chamar a API no resto da rodada.
function marcarSeEncerra(erro) {
  if (deveEncerrarRodada(erro) && typeof erro === "object") erro.encerraRodada = true;
  return erro;
}

export function criarClienteGemini({ chave, GoogleGenAI, modelo = MODELO_PADRAO } = {}) {
  if (!chave) return null;
  if (typeof GoogleGenAI !== "function") {
    throw new Error("criarClienteGemini precisa da classe GoogleGenAI do SDK do Gemini");
  }

  const ia = new GoogleGenAI({ apiKey: chave });
  return {
    modelo,
    // Pede a resposta em JSON, presa ao schema. O Gemini 3.8 não aceita mais `temperature`.
    async gerar(prompt, esquema) {
      let resposta;
      try {
        resposta = await ia.models.generateContent({
          model: modelo,
          contents: prompt,
          config: { responseMimeType: "application/json", responseJsonSchema: esquema },
        });
      } catch (erro) {
        throw marcarSeEncerra(erro);
      }
      if (typeof resposta?.text !== "string") throw new Error("a API não devolveu texto");
      return resposta.text;
    },
  };
}

// Junta dois clientes: usa o principal e, na primeira sobrecarga, passa para a reserva até o fim da rodada, para não
// insistir num modelo ocupado a cada termo. Cota esgotada ou chave recusada não passam para a reserva: o erro sobe
// marcado e o classificador encerra a rodada. `ultimoModelo` diz quem respondeu o último pedido.
export function comReserva(principal, reserva) {
  if (!principal || !reserva || reserva.modelo === principal.modelo) return principal;
  let usarReserva = false;
  const cliente = {
    modelo: principal.modelo,
    modeloReserva: reserva.modelo,
    ultimoModelo: null,
    async gerar(prompt, esquema) {
      if (!usarReserva) {
        try {
          const texto = await principal.gerar(prompt, esquema);
          cliente.ultimoModelo = principal.modelo;
          return texto;
        } catch (erro) {
          if (!deveUsarReserva(erro)) throw marcarSeEncerra(erro);
          usarReserva = true;
        }
      }
      let texto;
      try {
        texto = await reserva.gerar(prompt, esquema);
      } catch (erro) {
        throw marcarSeEncerra(erro);
      }
      cliente.ultimoModelo = reserva.modelo;
      return texto;
    },
  };
  return cliente;
}
