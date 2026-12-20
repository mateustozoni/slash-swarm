const english = new URLSearchParams(location.search).get("lang") === "en";
const pick = (pt, en) => (english ? en : pt);
const select = (id) => document.getElementById(id);
const language = document.querySelector("[data-language]");
const site = new URL("./", location.href);
if (english) {
  document.documentElement.lang = "en";
  document.title = "Slash Swarm — Coding agents for T3 Code";
  document.querySelector('meta[name="description"]').content =
    "Coordinate coding agents from your T3 Code conversation, follow their work in the terminal and ask for an independent review.";
  for (const element of document.querySelectorAll("[data-en]"))
    element.textContent = element.dataset.en;
  document.querySelector(".guide").href =
    "https://github.com/mateustozoni/slash-swarm/blob/main/README.en.md#use-it-in-t3-code-with-codex";
  language.lang = "pt-BR";
  language.hreflang = "pt-BR";
  language.textContent = "PT";
  language.setAttribute("aria-label", "Português");
} else {
  site.search = "?lang=en";
}
function updateLanguageLink() {
  site.hash = location.hash;
  language.href = site.href;
}
updateLanguageLink();
window.addEventListener("hashchange", updateLanguageLink);

const chapters = [
  [
    "coordinator",
    "flow-designer",
    "task.created",
    pick("Duas tarefas em paralelo", "Two tasks in parallel"),
    select("message-a").textContent,
    select("message-b").textContent,
  ],
  [
    "test-builder",
    "flow-designer",
    "help.answered",
    pick("Testes retomados", "Tests resumed"),
    pick(
      "Ao tentar de novo, usamos o mesmo identificador do carrinho?",
      "Does a retry reuse the cart ID?",
    ),
    pick(
      "Sim. Preserve o carrinho e inicie outra tentativa de pagamento.",
      "Yes. Keep the original cart ID and start a new payment attempt.",
    ),
  ],
  [
    "critic-1",
    "river",
    "review.submitted",
    pick("Correção solicitada", "Changes requested"),
    pick(
      "Dois toques rápidos criam duas tentativas de pagamento.",
      "Two fast taps create two payment attempts.",
    ),
    pick(
      "Vou bloquear o botão enquanto a primeira tentativa estiver pendente.",
      "I’ll disable the button until the first request settles.",
    ),
  ],
  [
    "river",
    "critic-2",
    "review.submitted",
    pick("Revisão aprovada", "Review passed"),
    pick(
      "A proteção está pronta. Preciso de uma nova revisão.",
      "The guard is in place. Ready for a fresh review.",
    ),
    pick(
      "Dois toques, uma tentativa de pagamento. O carrinho continua intacto.",
      "Two taps, one payment attempt. The cart contents are intact.",
    ),
  ],
];
const steps = document.querySelectorAll(".step");
for (const step of steps)
  step.addEventListener("click", () => {
    const index = Number(step.dataset.step);
    const [a, b, event, outcome, first, second] = chapters[index];
    for (const tab of steps) tab.setAttribute("aria-pressed", String(tab === step));
    for (const [id, value] of Object.entries({
      "sender-a": a,
      "sender-b": b,
      "message-a": first,
      "message-b": second,
      signal: event,
      outcome: outcome,
      stage: `0${index + 1} / 04`,
    }))
      select(id).textContent = value;
  });
for (const button of document.querySelectorAll("[data-copy]")) {
  const label = pick("Copiar", "Copy");
  button.textContent = label;
  button.setAttribute("aria-live", "polite");
  let reset;
  button.addEventListener("click", async () => {
    const code = select(button.dataset.copy);
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = pick("Copiado", "Copied");
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      button.textContent = pick("Selecionado", "Selected");
    }
    reset = setTimeout(() => {
      button.textContent = label;
    }, 2200);
  });
}
