// What an agent shows in its chat, and what it hears when the user says no.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const handoverMessages = {
  // The questions of mcp_app/chat.rs: "The agent ... wants to: ...".
  'pokazać w czacie coś spoza projektu: {target}': ['show something from outside the project in the chat: {target}', 'etwas von außerhalb des Projekts im Chat zeigen: {target}', 'mostrar en el chat algo de fuera del proyecto: {target}', 'montrer dans le chat quelque chose hors du projet : {target}', 'mostrar no chat algo de fora do projeto: {target}'],
  'pokazać w czacie {target} (może zawierać hasła lub klucze)': ['show {target} in the chat (it may contain passwords or keys)', '{target} im Chat zeigen (kann Passwörter oder Schlüssel enthalten)', 'mostrar {target} en el chat (puede contener contraseñas o claves)', 'montrer {target} dans le chat (peut contenir des mots de passe ou des clés)', 'mostrar {target} no chat (pode conter palavras-passe ou chaves)'],
  'Powód odmowy dla agenta (opcjonalnie)': ['Why not, for the agent (optional)', 'Grund der Ablehnung für den Agenten (optional)', 'Motivo del rechazo para el agente (opcional)', 'Motif du refus pour l\'agent (facultatif)', 'Motivo da recusa para o agente (opcional)'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
