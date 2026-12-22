//! The `help` text of the step format of a workflow (part of the topic `workflows`). Its examples are checked against the model
//! by the app's tests (`unimux-app/src/mcp_app/workflows.rs`).

/// One step per line; every kind of step is there.
pub const STEPS_HELP: &str = r#"trigger: manual, routine:<routineId> (each time a run of it ended well) or wait:<name> (the variable payload has the data, marked as data from outside); the last two only while the user has routines turned on.
steps: a JSON array of steps, run one after the other. Every step has its own id and a title:
{"kind":"prompt","id":"review","title":"Review","target":{"kind":"agent","agentRef":"builtin:claude"},"template":"Review the branch {{branch}}.","outputs":"risk: low|high\nfiles: list\nnote?: text"}
{"kind":"prompt","id":"cell","title":"Tests","target":{"kind":"cell","profileId":"claude"},"template":"Run the tests."}
{"kind":"condition","id":"found","title":"Any files","expr":"files"}
{"kind":"branch","id":"high","title":"High risk","expr":"risk == 'high' or files contains 'package.json'","thenSteps":[{"kind":"approval","id":"ok","title":"OK","text":"Go on with {{files}}?"}],"elseSteps":[]}
{"kind":"script","id":"count","title":"Count","script":{"argv":["node","scripts/count.mjs"]},"output":"count"}
{"kind":"notify","id":"done","title":"Done","text":"Risk {{risk}}, {{count}} open."}
prompt: a new turn in an Agent mode thread (one thread per agent and run) or a prompt in a new CLI cell. outputs are the typed answers the agent has to give, one "name: type" line each: text, number, int, yes/no, list or a|b|c; name? may be missing. Cells have none.
condition: false ends the run. Operators: == != < > contains and or not ( ); a name alone is true for yes, a number that is not 0 and a text or list that is not empty. approval: only the user answers it, in unimux; a rejection ends the run. script: runs in the project folder once the user has allowed its exact content; output names the variable for its last line. A run that begins while another one works in the same project may get a worktree of its own for its agents; its scripts still run in the project folder and do not see the changes made there. Answers, script outputs and the vars of run are variables: {{name}} in texts, name in expr. run takes only the declared inputs; a prompt gets those values below its text, marked as data. A run in which an agent has full access asks the user first; so do routines runNow and waits create that would start one.
At most 100 steps, branches 4 deep, one open run per workflow."#;
