//! What control talks about: the actions of an agent, what came of them, and why something could not be done.

use serde::{Deserialize, Serialize};

/// Elements read from one window at most.
pub const MAX_ELEMENTS: usize = 1500;
/// Characters of one answer about a window.
pub const MAX_TEXT: usize = 6000;
/// Characters of the name of an element.
pub const MAX_NAME: usize = 120;
/// Characters of a name in a question for the user.
pub const MAX_ASKED: usize = 600;
/// Characters of all the texts of the question an element stands in, as the user reads them.
pub const MAX_QUESTION: usize = 4000;
/// Characters of the value of a field in the text of a window.
pub const MAX_VALUE: usize = 300;
/// Characters of a document in the text of a window.
pub const MAX_DOCUMENT: usize = 3000;
/// Characters of one text that `find` sees and a change is looked for in.
pub const MAX_SEARCHED: usize = 200_000;
/// Lines about what changed after an act.
pub const MAX_CHANGES: usize = 40;
/// Pixels of the longer side of a picture.
pub const MAX_PICTURE: u32 = 1024;
/// Characters an agent types at once.
pub const MAX_TYPED: usize = 10_000;
/// Pages of one `scroll`.
pub const MAX_PAGES: u32 = 10;
/// Seconds of one `wait`.
pub const MAX_WAIT: u32 = 30;

/// Who wants something: a chat or a terminal cell.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Actor {
    /// The thread or the cell. Consents belong to it.
    pub id: String,
    pub name: String,
    /// The colour of the agent (0xRRGGBB): the frame around the window has it.
    pub color: Option<u32>,
    /// Somebody can answer and watch. False for automations, workflows and quiet runs: they get no control.
    pub attended: bool,
}

/// What an agent looks at: a window of an earlier answer, or the front window of a program by its name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Target {
    Window(u32),
    Program(String),
}

/// A part of a window for `picture`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Area {
    /// Around an element of the last look.
    Element(u32),
    /// Points of the last picture of the whole window.
    Rect { x: u32, y: u32, width: u32, height: u32 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    Up,
    Down,
    Left,
    Right,
}

/// One action of an agent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Action {
    /// The names of the running programs with a window. No titles: they hold subjects of mails and names.
    Programs,
    /// Starts an installed program by its name in the Start menu: no path, no arguments, no address.
    Open {
        program: String,
    },
    /// A window as text. `find` leaves only the lines with it, `page` counts from 1.
    Look {
        target: Target,
        find: Option<String>,
        page: Option<u32>,
    },
    Picture {
        target: Target,
        area: Option<Area>,
    },
    /// Presses, chooses, ticks or opens an element. `double` opens an item that one press only chooses.
    Click {
        window: u32,
        element: u32,
        double: bool,
    },
    /// Text into a field: at its end, or in place of what is there.
    Type {
        window: u32,
        element: u32,
        text: String,
        replace: bool,
    },
    Scroll {
        window: u32,
        element: Option<u32>,
        direction: Direction,
        pages: u32,
    },
    /// Until `text` is in the window, or no longer is with `gone`. Without a text only the time passes.
    Wait {
        window: u32,
        text: Option<String>,
        gone: bool,
        seconds: u32,
    },
    /// The end of the control: the frame goes.
    Done,
}

impl Action {
    /// Whether the action changes something in a program: it needs more than the consent to look.
    pub fn acts(&self) -> bool {
        matches!(self, Action::Open { .. } | Action::Click { .. } | Action::Type { .. } | Action::Scroll { .. })
    }

    /// What the action is about; None for the ones about no program.
    pub fn target(&self) -> Option<Target> {
        match self {
            Action::Programs | Action::Done => None,
            Action::Open { program } => Some(Target::Program(program.clone())),
            Action::Look { target, .. } | Action::Picture { target, .. } => Some(target.clone()),
            Action::Click { window, .. }
            | Action::Type { window, .. }
            | Action::Scroll { window, .. }
            | Action::Wait { window, .. } => Some(Target::Window(*window)),
        }
    }

    /// Whether what the agent gave can be used at all.
    pub fn check(&self) -> Result<(), ControlError> {
        let bad = |what: &str| Err(ControlError::BadInput { what: what.into() });
        match self {
            Action::Open { program } | Action::Look { target: Target::Program(program), .. } if program.trim().is_empty() => {
                bad("the name of the program is empty")
            }
            Action::Type { text, .. } if text.chars().count() > MAX_TYPED => bad("the text is longer than 10000 characters"),
            Action::Type { text, .. } if text.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t')) => {
                bad("the text has control characters")
            }
            Action::Scroll { pages, .. } if !(1..=MAX_PAGES).contains(pages) => bad("pages is 1 to 10"),
            Action::Wait { seconds, .. } if !(1..=MAX_WAIT).contains(seconds) => bad("seconds is 1 to 30"),
            Action::Wait { text: Some(text), .. } if text.trim().is_empty() => bad("the text to wait for is empty"),
            _ => Ok(()),
        }
    }
}

/// Why the user is asked about an element.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "why", content = "text", rename_all = "camelCase")]
pub enum Why {
    /// Its name says it.
    Name,
    /// A text beside it or in it: the question it answers.
    Text(String),
    /// The hint the program gives for it.
    Hint(String),
    /// The name a programmer gave.
    Id(String),
    /// Nobody can tell what it does.
    Unknown,
    /// Not everything in the window could be read.
    Unread,
    /// What is typed says it, or there is no way back from it.
    Typed,
    /// The entry of the Start menu gives the program orders (`--reset`).
    Orders(String),
}

/// What a question about one element is about, as it stands in the window right now. All of it but `is_cut` and the kind of
/// `why` are words of the other program: the app shows them as such.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct About {
    /// The title of the window; empty for an entry of the Start menu.
    pub window: String,
    /// What stands in the question the element belongs to, or right beside it: everything, or [`Self::is_cut`].
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub question: Vec<String>,
    /// The hint of the element, when neither `button` nor `why` says it already.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    /// The line of a list it stands in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row: Option<String>,
    pub why: Why,
    /// The whole text an agent wants to write, with every character in it: the app makes the ones nobody sees visible.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub typed: Option<String>,
    /// What stands in the field and is gone when the text comes in its place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lost: Option<Lost>,
    /// What the press makes of a box or a switch: on, or off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turns_on: Option<bool>,
    /// Something here is longer than what is shown, or hidden as a secret, so the question may not offer a yes.
    pub is_cut: bool,
    /// The window does not say what the step is about, or it says more than what stands here. The user hears that.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_unsure: bool,
    /// A code may stand in it: the user reads it, and nothing of it is written down.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub may_be_secret: bool,
}

/// The beginning of a text, or `***` for one that may be a code, and how many characters it has.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Lost {
    pub text: String,
    pub length: usize,
}

/// A picture of a window or a part of it (JPEG).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Picture {
    /// Base64.
    pub data: String,
    pub mime_type: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StepKind {
    Programs,
    Opened,
    Looked,
    Pictured,
    Pressed,
    Typed,
    Scrolled,
    Waited,
    Done,
}

/// What the user reads about one action in the chat: facts, the words are the app's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub kind: StepKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub program: Option<String>,
    /// The name of the element that was used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element: Option<String>,
    /// The whole text that was typed: this is what one wants to check later.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// Nobody can tell that the field takes no code or key, so the text is written down nowhere.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub may_be_secret: bool,
    /// It was sent, and nobody knows whether it happened.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_unsure: bool,
}

impl Step {
    pub fn new(kind: StepKind, program: Option<&str>) -> Self {
        Self { kind, program: program.map(String::from), element: None, text: None, may_be_secret: false, is_unsure: false }
    }
}

/// What came of an action: `text` is for the agent, `step` for the user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture: Option<Picture>,
    pub step: Step,
}

/// Why a program is never used.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Barred {
    /// unimux with its windows.
    Unimux,
    /// Password managers and wallets.
    Passwords,
    /// Sign-in, consent and security windows, and the tools that change Windows itself.
    System,
    /// Terminals, consoles and everything else that runs typed commands.
    Commands,
    /// Other computers: remote desktop and virtual machines.
    Remote,
    /// It runs as administrator.
    Administrator,
    /// Nobody can tell which program it is.
    Unknown,
}

/// Why an action did not happen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "code", rename_all = "camelCase")]
pub enum ControlError {
    /// Not on this system.
    NotAvailable,
    /// Switched off in the settings.
    Off,
    /// Nobody watches this run.
    Unattended,
    Locked,
    /// Another agent uses a program right now.
    Busy {
        who: String,
        seconds: u64,
    },
    BadInput {
        what: String,
    },
    NoProgram {
        name: String,
    },
    /// More than one program has this name.
    WhichProgram {
        names: Vec<String>,
    },
    NoWindow,
    /// The element is not in the window any more, or is another one now.
    Changed,
    Barred {
        program: String,
        why: Barred,
    },
    OnlyLook {
        program: String,
    },
    Refused {
        program: String,
    },
    /// Nobody answered the question in time.
    NoAnswer,
    Password,
    /// The element has nothing that can be used from behind.
    NotFromHere,
    Disabled,
    /// It takes no text: read only.
    ReadOnly,
    /// To add a text there would write everything in it anew: its format and the way back would be lost.
    WouldRewrite,
    NotResponding {
        program: String,
    },
    NoPicture {
        why: PictureProblem,
    },
    Stopped,
    Cancelled,
    /// The act was sent and nobody knows whether it happened: the helper broke, the program did not answer in time, or the
    /// call ended in the middle. `why` is there when the agent has to know that too: the user stopped it.
    MayHaveHappened {
        step: Box<Step>,
        why: Option<Box<ControlError>>,
    },
    /// The helper broke.
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PictureProblem {
    /// The window gave an empty picture.
    Blank,
    /// It cannot be told where its password fields are.
    Passwords,
    /// The window has another size than in the last picture.
    Resized,
    /// The part lies outside of the window.
    Outside,
}

impl ControlError {
    /// What an agent hears beside the reason when its last act was on its way already.
    pub const WAS_SENT: &str = "The last act was already sent and may have happened: tell the user to check.";

    /// The same with the step of the act nobody knows about; everything else stays as it is.
    #[must_use]
    pub fn of_step(self, step: &Step) -> Self {
        match self {
            Self::MayHaveHappened { why, .. } => {
                Self::MayHaveHappened { step: Box::new(Step { is_unsure: true, ..step.clone() }), why }
            }
            why => why,
        }
    }

    /// The sentence for the agent.
    pub fn for_agent(&self) -> String {
        match self {
            Self::NotAvailable => "Control of programs works on Windows only.".into(),
            Self::Off => "The user switched this off (Settings, App behaviour: Agents may use programs on this computer).".into(),
            Self::Unattended => "Nobody watches this run, so it cannot use programs of the computer.".into(),
            Self::Locked => "The computer is locked, so the control ended. Nothing was read or done.".into(),
            Self::Busy { who, seconds } => {
                format!("{who} is using a program right now, for {seconds} s. One agent at a time: try again later.")
            }
            Self::BadInput { what } => format!("Nothing was done: {what}."),
            Self::NoProgram { name } => format!("No program \"{name}\" was found. `programs` lists the running ones, `open` starts another."),
            Self::WhichProgram { names } => format!("Several programs have this name: {}. Give the full name.", names.join(", ")),
            Self::NoWindow => "This window is closed. Look at the program again.".into(),
            Self::Changed => "This element is gone or is another one now. Nothing was done: look again.".into(),
            Self::Barred { program, why } => match why {
                Barred::Unimux => "unimux itself is never used this way. Use the unimux tools.".into(),
                Barred::Passwords => format!("{program} keeps passwords, so agents never read or use it."),
                Barred::System => format!("{program} is a part of the security of Windows, so agents never read or use it."),
                Barred::Commands => format!("{program} runs commands, so agents never use it. Use your own command tool."),
                Barred::Remote => format!("{program} shows another computer, so agents never read or use it."),
                Barred::Administrator => format!("{program} runs as administrator, so an agent cannot use it."),
                Barred::Unknown => "Windows does not say which program this is, so it is never used.".into(),
            },
            Self::OnlyLook { program } => format!("In {program} an agent only looks: nothing was done."),
            Self::Refused { program } => format!("The user refused for {program}. Do not ask again in this turn."),
            Self::NoAnswer => {
                "Nobody answered this request in time. This is not a decision of the user. Go on without it, or stop and say what is missing."
                    .into()
            }
            Self::Password => "This is a password field: agents never read it or write in it. Ask the user to fill it in.".into(),
            Self::NotFromHere => "This element cannot be used from here. Try another one, or ask the user to do it.".into(),
            Self::Disabled => "This element is switched off in the program right now.".into(),
            Self::ReadOnly => "This field is read only.".into(),
            Self::WouldRewrite => {
                "Nothing was done: to add a text here would write the whole content anew, and its format and undo would be lost. \
                 Ask the user to add it, or give the whole new text with `replace`: the user is asked first."
                    .into()
            }
            // The helper itself took too long, before it was at any program.
            Self::NotResponding { program } if program.is_empty() => {
                "The control does not respond right now. Try once more.".into()
            }
            Self::NotResponding { program } => format!("{program} does not respond."),
            Self::NoPicture { why } => match why {
                PictureProblem::Blank => "The window gave an empty picture. Use `look`: it reads the window as text.",
                PictureProblem::Passwords => {
                    "No picture: it cannot be told where the password fields of this window are. Use `look`."
                }
                PictureProblem::Resized => {
                    "The window has another size now. Take a picture of the whole window first, then of a part."
                }
                PictureProblem::Outside => "This part lies outside of the window.",
            }
            .into(),
            Self::Stopped => "The user stopped the control. Do not use it again in this turn.".into(),
            Self::Cancelled => "Cancelled, nothing was done.".into(),
            Self::MayHaveHappened { why: None, .. } => {
                "It may have happened: look at the window before you try again. Do not repeat it without a look.".into()
            }
            Self::MayHaveHappened { why: Some(why), .. } => format!("{} {}", why.for_agent(), Self::WAS_SENT),
            Self::Failed => "The control does not work right now. Try once more.".into(),
        }
    }
}
