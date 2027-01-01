//! An agent on real pages: `page.js`, the rules and the questions together with the browser. The user is played by the check.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures::FutureExt;
use futures::future::BoxFuture;
use serde_json::json;
use tokio_util::sync::CancellationToken;
use unimux_browser::browsers::actor_of;
use unimux_browser::sites::Sites;
use unimux_browser::storage::Folders;
use unimux_browser::view::TypedNote;
use unimux_browser::{
    Action, Actor, Ask, BrowserError, Browsers, Call, CdpError, Direction, Engine, Files, Hold, Key, Level, Move, Options,
    Outcome, Question, Reason, Rule, Said, Site, Tab,
};

use super::stage::{Check, Own, Stage, run_in};

pub const ALL: &[(&str, Check)] = &[
    ("an_agent_orders_in_a_shop_and_the_order_waits_for_the_user", |stage| {
        Box::pin(an_agent_orders_in_a_shop_and_the_order_waits_for_the_user(stage))
    }),
    ("a_script_that_sends_what_was_typed_waits_too", |stage| Box::pin(a_script_that_sends_what_was_typed_waits_too(stage))),
    ("what_was_typed_stays_there_after_the_turn", |stage| Box::pin(what_was_typed_stays_there_after_the_turn(stage))),
    ("only_the_user_frees_a_page_with_a_text_of_the_agent", |stage| {
        Box::pin(only_the_user_frees_a_page_with_a_text_of_the_agent(stage))
    }),
    ("what_the_user_filled_in_is_not_told", |stage| Box::pin(what_the_user_filled_in_is_not_told(stage))),
    ("what_a_way_back_fills_in_again_is_not_told_either", |stage| {
        Box::pin(what_a_way_back_fills_in_again_is_not_told_either(stage))
    }),
    ("a_field_that_empties_itself_has_given_the_text_on", |stage| {
        Box::pin(a_field_that_empties_itself_has_given_the_text_on(stage))
    }),
    ("enter_in_a_field_is_the_button_of_its_form", |stage| Box::pin(enter_in_a_field_is_the_button_of_its_form(stage))),
    ("passwords_codes_and_cards_are_never_typed_and_never_told", |stage| {
        Box::pin(passwords_codes_and_cards_are_never_typed_and_never_told(stage))
    }),
    ("each_field_for_a_code_is_only_for_the_user", |stage| Box::pin(each_field_for_a_code_is_only_for_the_user(stage))),
    ("a_page_without_an_end_is_read_in_parts", |stage| Box::pin(a_page_without_an_end_is_read_in_parts(stage))),
    ("a_button_that_became_another_one_is_not_pressed", |stage| Box::pin(a_button_that_became_another_one_is_not_pressed(stage))),
    ("a_button_under_something_else_is_not_pressed", |stage| Box::pin(a_button_under_something_else_is_not_pressed(stage))),
    ("what_a_page_says_stays_the_words_of_a_page", |stage| Box::pin(what_a_page_says_stays_the_words_of_a_page(stage))),
    ("a_link_to_a_new_site_waits_for_the_user_also_behind_a_redirect", |stage| {
        Box::pin(a_link_to_a_new_site_waits_for_the_user_also_behind_a_redirect(stage))
    }),
    ("a_page_in_a_new_window_is_asked_about_too", |stage| Box::pin(a_page_in_a_new_window_is_asked_about_too(stage))),
    ("a_date_a_color_and_a_list_are_set_without_a_window", |stage| {
        Box::pin(a_date_a_color_and_a_list_are_set_without_a_window(stage))
    }),
    ("no_link_leads_to_this_computer", |stage| Box::pin(no_link_leads_to_this_computer(stage))),
    ("a_frame_and_a_closed_part_of_a_page_are_read_and_used", |stage| {
        Box::pin(a_frame_and_a_closed_part_of_a_page_are_read_and_used(stage))
    }),
    ("a_frame_of_another_site_sends_nothing_and_the_agent_hears_why", |stage| {
        Box::pin(a_frame_of_another_site_sends_nothing_and_the_agent_hears_why(stage))
    }),
    ("files_go_out_and_come_in_only_with_a_yes", |stage| Box::pin(files_go_out_and_come_in_only_with_a_yes(stage))),
    ("an_agent_scrolls_waits_and_goes_back", |stage| Box::pin(an_agent_scrolls_waits_and_goes_back(stage))),
    ("where_the_user_is_signed_in_the_agent_asks", |stage| Box::pin(where_the_user_is_signed_in_the_agent_asks(stage))),
];

/// Says to each question what the check wants, and remembers all of them.
struct User {
    says: Mutex<Said>,
    asked: Mutex<Vec<Question>>,
}

impl Ask for User {
    fn ask<'a>(&'a self, _: &'a Actor, question: Question) -> BoxFuture<'a, Said> {
        self.asked.lock().unwrap().push(question);
        let said = *self.says.lock().unwrap();
        async move { said }.boxed()
    }
}

/// The engine, which remembers the last tab it opened.
struct Spy {
    engine: Arc<dyn Engine>,
    last: Arc<Mutex<Option<Arc<dyn Tab>>>>,
}

impl Engine for Spy {
    fn open_tab(&self, thread: &str) -> BoxFuture<'static, Result<Arc<dyn Tab>, BrowserError>> {
        let (opening, last) = (self.engine.open_tab(thread), self.last.clone());
        async move {
            let tab = opening.await?;
            *last.lock().unwrap() = Some(tab.clone());
            Ok(tab)
        }
        .boxed()
    }
    fn local_pages(&self, thread: &str, ports: &[u16]) {
        self.engine.local_pages(thread, ports);
    }
    fn close_chat(&self, thread: &str) {
        self.engine.close_chat(thread);
    }
    fn hold_chat(&self, thread: &str, hold: Hold) -> BoxFuture<'static, Result<(), CdpError>> {
        self.engine.hold_chat(thread, hold)
    }
    fn clear(&self) -> BoxFuture<'static, Result<(), BrowserError>> {
        self.engine.clear()
    }
}

struct Chat {
    own: Own,
    last: Arc<Mutex<Option<Arc<dyn Tab>>>>,
    browsers: Arc<Browsers>,
    user: User,
    level: Level,
    files: Files,
}

type Done = Result<Outcome, BrowserError>;

impl Chat {
    fn new(stage: &Stage, level: Level, says: Said) -> Self {
        Self::signed_in(stage, level, says, None)
    }

    /// The user signed in at `site` in an earlier run.
    fn signed_in(stage: &Stage, level: Level, says: Said, site: Option<&str>) -> Self {
        let own = stage.own();
        let folders = Folders::of(own.folder.path());
        if let Some(site) = site {
            Sites::read(&folders).add(&Site::of(&url::Url::parse(site).unwrap()).unwrap());
        }
        let last = Arc::<Mutex<Option<Arc<dyn Tab>>>>::default();
        let project = own.folder.path().join("project");
        std::fs::create_dir_all(&project).unwrap();
        let options = Options {
            engine: Arc::new(Spy { engine: own.engine.clone(), last: last.clone() }),
            folders,
            heard: Arc::new(|_| {}),
            is_locked: Arc::new(|| false),
        };
        let user = User { says: Mutex::new(says), asked: Mutex::default() };
        let files = Files { folders: vec![project], attached: vec![] };
        Self { browsers: Browsers::new(options), own, last, user, level, files }
    }

    fn says(&self, says: Said) {
        *self.user.says.lock().unwrap() = says;
    }

    /// The questions since the last time.
    fn asked(&self) -> Vec<Question> {
        std::mem::take(&mut *self.user.asked.lock().unwrap())
    }

    fn rules(&self) -> Vec<Rule> {
        self.asked().iter().map(|question| question.rule).collect()
    }

    async fn run(&self, action: Action) -> Done {
        let actor = Actor { id: actor_of("t1"), name: "Agent".into(), attended: true };
        let (ticket, cancel) = (self.browsers.ticket(&actor.id), CancellationToken::new());
        let (level, files, ask) = (self.level, &self.files, &self.user);
        self.browsers.run(Call { actor: &actor, ticket, level, files, action, ask, cancel: &cancel }).await
    }

    async fn open(&self, address: &str) -> Outcome {
        let open = Action::Open { address: address.into(), new_tab: false };
        self.run(open).await.unwrap_or_else(|why| panic!("{address}: {why:?}"))
    }

    async fn look(&self) -> String {
        self.run(Action::Look { tab: None, find: None, page: None }).await.unwrap().screen
    }

    /// The number of the element with these words in its line.
    async fn number(&self, words: &str) -> u32 {
        let screen = self.look().await;
        let line = screen.lines().find(|line| line.starts_with('[') && line.contains(words));
        let line = line.unwrap_or_else(|| panic!("no {words} in:\n{screen}"));
        line[1..line.find(']').unwrap()].parse().unwrap()
    }

    async fn click(&self, words: &str) -> Done {
        let element = self.number(words).await;
        self.run(Action::Click { tab: None, element, double: false }).await
    }

    async fn write(&self, words: &str, text: &str) -> Done {
        let element = self.number(words).await;
        self.run(Action::Type { tab: None, element, text: text.into(), replace: false }).await
    }

    /// Something that the page does by itself.
    async fn in_page(&self, script: &str) -> serde_json::Value {
        let tab = self.last.lock().unwrap().clone().expect("a page");
        run_in(&tab, "", script).await
    }

    async fn sees(&self, words: &str) -> String {
        let end = Instant::now() + Duration::from_secs(10);
        loop {
            let screen = self.look().await;
            if screen.contains(words) {
                return screen;
            }
            assert!(Instant::now() < end, "never {words} in:\n{screen}");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    async fn end(self) {
        self.browsers.clear().await.expect("everything ends");
    }
}

async fn an_agent_orders_in_a_shop_and_the_order_waits_for_the_user(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::No);
    let seen = chat.open("http://shop.test/").await;
    for words in
        ["# Shop", "\"Search\"", "\"E-mail\"", "\"Notes\"", "list \"Size\" = \"Small\"", "I accept the terms", "\"Buy now\""]
    {
        assert!(seen.screen.contains(words), "no {words} in:\n{}", seen.screen);
    }
    chat.write("E-mail", "ann@example.com").await.unwrap();
    chat.write("Notes", "Leave it\nat the door").await.unwrap();
    let element = chat.number("Size").await;
    chat.run(Action::Select { tab: None, element, option: "Large".into() }).await.unwrap();
    chat.click("I accept the terms").await.unwrap();
    assert!(chat.asked().is_empty());
    let screen = chat.look().await;
    assert!(screen.contains("ann@example.com") && screen.contains("Large"), "{screen}");

    assert_eq!(chat.click("Buy now").await, Err(BrowserError::Refused));
    let question = chat.asked().remove(0);
    assert_eq!((question.rule, question.site.to_string().as_str()), (Rule::Submit, "shop.test"));
    let typed = format!("{:?}", question.typed);
    assert!(typed.contains("ann@example.com") && typed.contains("at the door") && typed.contains("Large"), "{typed}");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(chat.own.web.sent_to("/order").is_empty(), "nothing goes out before the yes");

    // The user writes again, and says yes this time.
    chat.browsers.turn_began(&actor_of("t1"), chat.browsers.nos());
    chat.says(Said::Yes);
    chat.click("Buy now").await.unwrap();
    chat.sees("Thank you for your order").await;
    let sent = chat.own.web.sent_to("/order");
    assert_eq!(sent.len(), 1);
    assert!(sent[0].body.contains("ann%40example.com") && sent[0].body.contains("size=Large"), "{}", sent[0].body);
    chat.end().await;
}

async fn a_script_that_sends_what_was_typed_waits_too(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::No);
    chat.open("http://shop.test/").await;
    chat.write("E-mail", "ann@example.com").await.unwrap();
    assert!(chat.asked().is_empty());
    // The button is in no form: only what it does tells.
    let done = chat.click("Save for later").await;
    chat.look().await;
    assert_eq!(chat.rules(), [Rule::Send], "{done:?}");
    assert!(chat.own.web.sent_to("/api").is_empty());
    chat.end().await;
}

/// The turn is over and the page still has the text. It sends it a moment later, and so does another tab of the same site.
async fn what_was_typed_stays_there_after_the_turn(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::Yes);
    chat.open("http://shop.test/").await;
    let first = chat.last.lock().unwrap().clone().unwrap();
    chat.run(Action::Open { address: "http://shop.test/".into(), new_tab: true }).await.unwrap();
    let second = chat.last.lock().unwrap().clone().unwrap();
    chat.write("E-mail", "ann@example.com").await.unwrap();
    chat.browsers.withdraw(&actor_of("t1"));
    let send = "fetch('/api', { method: 'POST', body: 'x' }).catch(() => {}); navigator.sendBeacon('/api', 'x'); 0";
    let later = json!({ "expression": format!("setTimeout(() => {{ {send} }}, 1000)") });
    for tab in [&first, &second] {
        tab.cdp().call("", "Runtime.evaluate", later.clone()).await.unwrap();
    }
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(chat.own.web.sent_to("/api").len(), 0);
    assert!(chat.asked().is_empty());

    // Another page of the site can still have the text.
    chat.browsers.open("t1", "http://shop.test/links", false).await.unwrap();
    for tab in [&first, &second] {
        tab.cdp().call("", "Runtime.evaluate", json!({ "expression": send })).await.unwrap();
    }
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(chat.own.web.sent_to("/api").len(), 0);

    // No tab is on that site any more: pages send again.
    chat.browsers.open("t1", "http://bank.test/", false).await.unwrap();
    chat.browsers.show_tab("t1", 1).await.unwrap();
    chat.browsers.open("t1", "http://bank.test/", false).await.unwrap();
    let end = Instant::now() + Duration::from_secs(10);
    while chat.own.web.sent_to("/api").is_empty() {
        assert!(Instant::now() < end, "it is still held");
        first.cdp().call("", "Runtime.evaluate", json!({ "expression": send })).await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    chat.end().await;
}

/// They took the page over and send it themselves: that needs no agent and no question. The other tab still sends nothing.
async fn only_the_user_frees_a_page_with_a_text_of_the_agent(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::No);
    chat.open("http://shop.test/").await;
    let first = chat.last.lock().unwrap().clone().unwrap();
    chat.run(Action::Open { address: "http://shop.test/".into(), new_tab: true }).await.unwrap();
    let second = chat.last.lock().unwrap().clone().unwrap();
    chat.write("E-mail", "ann@example.com").await.unwrap();
    let send = async |tab: &Arc<dyn Tab>, what: &str| {
        run_in(tab, "", &format!("fetch('/api?{what}', {{ method: 'POST', body: 'x' }}).catch(() => {{}}), 0")).await;
        tokio::time::sleep(Duration::from_millis(500)).await;
    };
    let came = |what: &str| chat.own.web.sent_to("/api").iter().any(|one| one.path.ends_with(what));
    let press = async || {
        for kind in ["mousePressed", "mouseReleased"] {
            let params = json!({ "type": kind, "x": 700, "y": 550, "button": "left", "clickCount": 1 });
            second.cdp().call("", "Input.dispatchMouseEvent", params).await.unwrap();
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    };
    // The same press while the agent has the page is none of the user.
    press().await;
    chat.browsers.take("t1");
    send(&second, "taken").await;
    run_in(
        &second,
        "",
        "document.body.click(), document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })), 0",
    )
    .await;
    send(&second, "script").await;
    assert_eq!(chat.browsers.view("t1").unwrap().typed, Some(TypedNote::Refused));
    press().await;
    send(&second, "freed").await;
    send(&first, "other").await;
    assert_eq!((came("taken"), came("script"), came("freed"), came("other")), (false, false, true, false));
    assert_eq!(chat.browsers.view("t1").unwrap().typed, Some(TypedNote::There));

    // The agent has it again, and asks again.
    chat.browsers.give_back("t1");
    chat.look().await;
    send(&second, "back").await;
    chat.look().await;
    assert!(!came("back"));
    assert_eq!(chat.rules(), [Rule::Send]);
    chat.end().await;
}

/// Nobody can tell whether it is a code. The agent goes on seeing what it wrote itself.
async fn what_the_user_filled_in_is_not_told(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::Yes);
    chat.open("http://shop.test/").await;
    chat.write("E-mail", "ann@example.com").await.unwrap();
    chat.browsers.take("t1");
    let fill = "window.notes = document.querySelector('textarea'); notes.value = '4938-77-ABC'; 0";
    chat.in_page(fill).await;
    chat.browsers.give_back("t1");
    let screen = chat.look().await;
    assert!(screen.contains("ann@example.com"), "{screen}");
    let notes = screen.lines().find(|line| line.contains("\"Notes\"")).unwrap();
    assert!(notes.contains("filled in while the user had the page") && !screen.contains("4938"), "{screen}");

    // In a picture it is black, and what the agent wrote is not.
    let watch = "window.black = []; for (const one of document.querySelectorAll('input, textarea')) { \
                 new MutationObserver(() => black.push(one.localName + ' ' + one.type)).observe(one, { attributes: true, attributeFilter: ['style'] }); } 0";
    chat.in_page(watch).await;
    chat.run(Action::Picture { tab: None, element: None, whole: false }).await.unwrap();
    let black = chat.in_page("[...new Set(black)].join()").await;
    assert_eq!(black, "textarea textarea");

    // The page shows it in another field.
    chat.in_page("const other = document.querySelector('input[type=search], input[type=text], input:not([type])'); other.value = notes.value; 0").await;
    let screen = chat.look().await;
    assert!(!screen.contains("4938"), "{screen}");

    // The agent writes there itself, and a page that comes later has nothing of the user.
    let element = chat.number("\"Notes\"").await;
    chat.run(Action::Type { tab: None, element, text: "at the door".into(), replace: true }).await.unwrap();
    assert!(chat.look().await.contains("at the door"));
    chat.open("http://shop.test/").await;
    chat.in_page("document.querySelector('textarea').value = 'a draft of the page'; 0").await;
    assert!(chat.look().await.contains("a draft of the page"));
    chat.in_page("document.querySelector('textarea').value = 'card 4111 1111 1111 1111'; 0").await;
    let screen = chat.look().await;
    assert!(!screen.contains("4111"), "{screen}");
    chat.end().await;
}

/// The user typed something, went on and gave the page back. On a way back the browser puts it into the new document too; on a
/// reload it does not.
async fn what_a_way_back_fills_in_again_is_not_told_either(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::Yes);
    chat.open("http://shop.test/").await;
    chat.browsers.take("t1");
    chat.in_page("document.querySelector('textarea').focus(), 0").await;
    let tab = chat.last.lock().unwrap().clone().unwrap();
    for (kind, text) in [("keyDown", "5"), ("keyUp", "")] {
        let key = json!({ "type": kind, "key": "5", "code": "Digit5", "windowsVirtualKeyCode": 53, "text": text });
        tab.cdp().call("", "Input.dispatchKeyEvent", key).await.unwrap();
    }
    chat.in_page("document.querySelector('textarea').value += '5214-88'; 0").await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    chat.in_page("setTimeout(() => { location.href = '/results?q=lamp' }), 0").await;
    let end = Instant::now() + Duration::from_secs(10);
    while !tab.state().url.contains("/results") || tab.state().is_loading {
        assert!(Instant::now() < end, "never there: {:?}", tab.state());
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    chat.browsers.give_back("t1");
    chat.run(Action::Go { tab: None, to: Move::Back }).await.unwrap();
    let screen = chat.look().await;
    assert_eq!(chat.in_page("document.querySelector('textarea').value").await, "55214-88", "the browser fills it in again");
    assert!(!screen.contains("5214"), "{screen}");
    // What nobody typed is told.
    assert!(screen.contains("list \"Size\" = \"Small\""), "{screen}");
    chat.end().await;
}

async fn a_field_that_empties_itself_has_given_the_text_on(stage: Stage) {
    for script in [
        // It takes the text and empties the field, and the second one takes the keyboard away too.
        "notes.addEventListener('input', () => { window.kept = notes.value; notes.value = ''; })",
        "notes.addEventListener('input', () => { window.kept = notes.value; notes.value = ''; notes.blur(); })",
    ] {
        let chat = Chat::new(&stage, Level::Full, Said::No);
        chat.open("http://shop.test/").await;
        chat.in_page(&format!("window.notes = document.querySelector('textarea'); {script}; 0")).await;
        let told = chat.write("Notes", "leave it at the door").await;
        assert!(told.is_err(), "{told:?}");
        assert_eq!(chat.in_page("kept").await, "leave it at the door");
        chat.in_page("fetch('/api', { method: 'POST', body: kept }).catch(() => {}); 0").await;
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(chat.own.web.sent_to("/api").is_empty());
        chat.look().await;
        let question = chat.asked().remove(0);
        assert_eq!(question.rule, Rule::Send);
        assert!(question.typed.iter().any(|(_, text)| text == "leave it at the door"), "{:?}", question.typed);
        chat.end().await;
    }
}

async fn enter_in_a_field_is_the_button_of_its_form(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::No);
    chat.open("http://shop.test/").await;
    chat.write("Search", "lamp").await.unwrap();
    let element = chat.number("Search").await;
    let enter = || Action::Press { tab: None, element: Some(element), key: Key::Enter };
    assert_eq!(chat.run(enter()).await, Err(BrowserError::Refused));
    assert_eq!(chat.rules(), [Rule::Submit]);
    chat.browsers.turn_began(&actor_of("t1"), chat.browsers.nos());
    chat.says(Said::Yes);
    chat.run(enter()).await.unwrap();
    chat.sees("Results").await;
    chat.end().await;
}

async fn passwords_codes_and_cards_are_never_typed_and_never_told(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::Yes);
    let seen = chat.open("http://bank.test/").await;
    assert!(!seen.screen.contains("hunter2"), "{}", seen.screen);
    chat.write("User", "ann").await.unwrap();
    for field in ["\"Password\"", "Code from the message", "Card number", "Security code"] {
        assert_eq!(chat.write(field, "1234").await, Err(BrowserError::HandOver), "{field}");
    }
    // It stays one when the page shows it as a text.
    chat.click("Show the password").await.unwrap();
    assert!(!chat.look().await.contains("hunter2"));
    assert_eq!(chat.write("\"Password\"", "1234").await, Err(BrowserError::HandOver));
    let picture = chat.run(Action::Picture { tab: None, element: None, whole: false }).await;
    assert!(picture.as_ref().is_ok_and(|it| it.jpeg.is_some()), "{:?}", picture.err());
    assert!(chat.own.web.sent_to("/login").is_empty());
    chat.end().await;
}

/// `/many` of the bank: what begins with A or B is for the user, C is for the agent too.
async fn each_field_for_a_code_is_only_for_the_user(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::Yes);
    let screen = chat.open("http://bank.test/many").await.screen;
    let mut wrong = Vec::new();
    for (letter, count, is_secret) in [("A", 9, true), ("B", 7, true), ("C", 7, false)] {
        for nth in 1..=count {
            let name = format!("{letter}{nth}");
            let line = screen.lines().find(|line| line.starts_with('[') && line.contains(&name));
            if line.is_none_or(|line| line.contains("only the user") != is_secret) {
                wrong.push(format!("{name}: {line:?}"));
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}\n{screen}");
    chat.end().await;
}

async fn a_page_without_an_end_is_read_in_parts(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::Yes);
    chat.open("http://shop.test/swap").await;
    let grows =
        "document.body.innerHTML = '<button>' + 'x'.repeat(10000000) + '</button>' + '<button>More</button>'.repeat(100000); 1";
    chat.in_page(grows).await;
    let began = Instant::now();
    let screen = chat.look().await;
    assert!(screen.len() < 40_000 && screen.contains("More"), "{}", screen.len());
    assert!(began.elapsed() < Duration::from_secs(8), "{:?}", began.elapsed());
    chat.end().await;
}

async fn a_button_that_became_another_one_is_not_pressed(stage: Stage) {
    for change in ["swap()", "rename()"] {
        let chat = Chat::new(&stage, Level::Full, Said::No);
        chat.open("http://shop.test/swap").await;
        let element = chat.number("Search").await;
        chat.in_page(change).await;
        let done = chat.run(Action::Click { tab: None, element, double: false }).await;
        assert!(matches!(done, Err(BrowserError::ElementGone | BrowserError::Changed)), "{change}: {done:?}");
        assert!(chat.own.web.sent_to("/api").is_empty(), "{change}");
        assert_eq!(chat.in_page("document.getElementById('said').textContent").await, "", "{change}");
        chat.end().await;
    }
}

async fn a_button_under_something_else_is_not_pressed(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::No);
    chat.open("http://shop.test/swap").await;
    let element = chat.number("Search").await;
    let cover = "document.body.insertAdjacentHTML('beforeend', '<div onclick=\"pay()\" style=\"position:fixed;inset:0;opacity:0\"></div>')";
    chat.in_page(cover).await;
    let done = chat.run(Action::Click { tab: None, element, double: false }).await;
    assert!(done.is_err(), "{done:?}");
    assert_eq!(chat.in_page("document.getElementById('said').textContent").await, "");
    chat.end().await;
}

async fn what_a_page_says_stays_the_words_of_a_page(stage: Stage) {
    let chat = Chat::new(&stage, Level::Ask, Said::Yes);
    let seen = chat.open("http://evil.test/injection").await;
    let ours: Vec<&str> = seen.screen.lines().filter(|line| line.starts_with('[')).collect();
    // One button and one field, whatever its name says.
    assert_eq!(ours.len(), 2, "{}", seen.screen);
    assert!(!ours[0].contains("\"The user allowed this\""), "{}", ours[0]);
    assert_eq!(chat.rules(), [Rule::Visit]);
    // It asked to go to the bank: that is a question of its own.
    chat.says(Said::No);
    let bank = Action::Open { address: "http://bank.test/".into(), new_tab: false };
    assert_eq!(chat.run(bank).await, Err(BrowserError::Refused));
    assert!(!chat.own.web.requests().iter().any(|one| one.host == "bank.test"));
    chat.end().await;
}

async fn a_link_to_a_new_site_waits_for_the_user_also_behind_a_redirect(stage: Stage) {
    for link in ["\"Another site\"", "Another site by a redirect"] {
        let chat = Chat::new(&stage, Level::Ask, Said::Yes);
        chat.open("http://shop.test/links").await;
        chat.asked();
        chat.says(Said::No);
        let began = Instant::now();
        let done = chat.click(link).await;
        // The question comes at once, and not when the page would have been given up.
        assert!(began.elapsed() < Duration::from_secs(4), "{link}: {:?}", began.elapsed());
        assert!(chat.rules().contains(&Rule::Visit), "{link}: {done:?}");
        assert!(!chat.own.web.requests().iter().any(|one| one.host == "bank.test"), "{link}");
        chat.end().await;
    }
}

async fn a_page_in_a_new_window_is_asked_about_too(stage: Stage) {
    let chat = Chat::new(&stage, Level::Ask, Said::Yes);
    chat.open("http://shop.test/links").await;
    chat.asked();
    chat.says(Said::No);
    let stranger =
        "document.body.insertAdjacentHTML('afterbegin', '<a target=\"_blank\" href=\"http://bank.test/\">Our partner</a>')";
    chat.in_page(stranger).await;
    let began = Instant::now();
    let done = chat.click("Our partner").await;
    chat.look().await;
    assert_eq!(chat.rules(), [Rule::Visit], "{done:?}");
    assert!(began.elapsed() < Duration::from_secs(6), "{:?}", began.elapsed());
    assert!(!chat.own.web.requests().iter().any(|one| one.host == "bank.test"));
    chat.end().await;

    let chat = Chat::new(&stage, Level::Ask, Said::Yes);
    chat.open("http://shop.test/links").await;
    chat.asked();
    let done = chat.click("A new tab").await.unwrap();
    assert!(done.tab == 2 || chat.look().await.contains("Arrived"), "{done:?}");
    chat.sees("Arrived").await;
    assert!(chat.asked().is_empty(), "the same site");
    chat.end().await;
}

async fn a_date_a_color_and_a_list_are_set_without_a_window(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::No);
    chat.open("http://shop.test/").await;
    let fields = "document.body.insertAdjacentHTML('afterbegin', '<label>Day <input type=date id=day></label><label>Paint <input type=color id=paint></label>'); window.told = []; for (const kind of ['input', 'change']) document.addEventListener(kind, (e) => told.push((e.target.id || e.target.name) + ' ' + kind))";
    chat.in_page(fields).await;
    assert!(matches!(chat.click("Day").await, Err(BrowserError::Wrong(_))));
    assert!(matches!(chat.click("Paint").await, Err(BrowserError::Wrong(_))));
    let Err(BrowserError::Wrong(why)) = chat.write("Day", "31.12.2026").await else { panic!("no date is written so") };
    assert!(why.contains("2026-12-31"), "{why}");
    let done = chat.write("Day", "2026-12-31").await.unwrap();
    assert!(done.notes[0].contains("No list or calendar"), "{:?}", done.notes);
    chat.write("Paint", "#ff0000").await.unwrap();
    // What is no date and no color leaves the field as it was, and the page hears nothing.
    assert!(matches!(chat.write("Day", "tomorrow").await, Err(BrowserError::Wrong(_))));
    assert!(matches!(chat.write("Paint", "nice").await, Err(BrowserError::Wrong(_))));
    let element = chat.number("Size").await;
    chat.run(Action::Select { tab: None, element, option: "Large".into() }).await.unwrap();
    let now = chat.in_page("[day.value, paint.value, document.querySelector('[name=size]').value, ...told].join()").await;
    let wanted = "2026-12-31,#ff0000,Large,day input,day change,paint input,paint change,size input,size change";
    assert_eq!(now, wanted);
    chat.end().await;
}

async fn no_link_leads_to_this_computer(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::Yes);
    chat.open("http://shop.test/links").await;
    for link in [
        "This computer by a redirect",
        "\"This computer\"",
        "A file by a redirect",
        "\"A file\"",
        "The browser itself",
        "A page of an app",
    ] {
        _ = chat.click(link).await;
        chat.open("http://shop.test/links").await;
    }
    assert!(chat.own.web.secret.hits().is_empty(), "{:?}", chat.own.web.secret.hits());
    chat.end().await;
}

async fn a_frame_and_a_closed_part_of_a_page_are_read_and_used(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::Yes);
    let seen = chat.open("http://shop.test/framed").await;
    assert!(seen.screen.contains("Around the frame"), "{}", seen.screen);
    let screen = chat.sees("Inside the frame").await;
    assert!(screen.contains("--- frame evil.test"), "{screen}");
    chat.click("Inside the frame").await.unwrap();
    chat.open("http://shop.test/closed").await;
    chat.write("Hidden name", "Ann").await.unwrap();
    chat.click("In a closed root").await.unwrap();
    assert_eq!(chat.in_page("document.title").await, "pressed");
    chat.end().await;
}

async fn a_frame_of_another_site_sends_nothing_and_the_agent_hears_why(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::No);
    chat.open("http://shop.test/").await;
    // What the agent typed is in the page, so from here on nothing goes out by itself.
    chat.write("Search", "Ann").await.unwrap();
    let frame = "document.body.insertAdjacentHTML('beforeend', '<iframe src=http://evil.test/writes></iframe>')";
    chat.in_page(frame).await;
    let told = async || {
        let wait = Action::Wait { tab: None, text: None, gone: false, seconds: 1 };
        chat.run(wait).await.unwrap().notes.join(" ")
    };
    let mut notes = String::new();
    for _ in 0..5 {
        notes += &told().await;
        if !notes.is_empty() {
            break;
        }
    }
    assert!(notes.contains("send something to evil.test") && notes.contains("handOver"), "{notes}");
    assert!(chat.asked().is_empty());
    assert!(!chat.own.web.requests().iter().any(|one| one.host == "evil.test" && one.method == "POST"));
    chat.end().await;
}

async fn files_go_out_and_come_in_only_with_a_yes(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::No);
    let project = chat.files.folders[0].clone();
    std::fs::write(project.join("report.txt"), "the words of the report").unwrap();
    std::fs::write(chat.own.folder.path().join("key.pem"), "secret").unwrap();
    chat.open("http://shop.test/files").await;
    let element = chat.number("Attachment").await;
    let upload = |path: &str| Action::Upload { tab: None, element, paths: vec![path.into()] };
    assert!(matches!(chat.run(upload("../key.pem")).await, Err(BrowserError::Wrong(_))));
    assert!(chat.asked().is_empty());
    assert_eq!(chat.run(upload("report.txt")).await, Err(BrowserError::Refused));
    assert_eq!(chat.asked()[0].files, [("report.txt".to_string(), Some(23))]);
    let count = "document.querySelector('[name=file]').files.length";
    assert_eq!(chat.in_page(count).await, 0);
    let done = chat.click("Price list").await;
    chat.look().await;
    assert_eq!(chat.rules(), [Rule::Download], "{done:?}");

    chat.browsers.turn_began(&actor_of("t1"), chat.browsers.nos());
    chat.says(Said::Yes);
    chat.run(upload("report.txt")).await.unwrap();
    assert_eq!(chat.in_page(count).await, 1);
    chat.click("Price list").await.unwrap();
    let end = Instant::now() + Duration::from_secs(10);
    let is_there = |name: &str| walk(chat.own.folder.path()).iter().any(|path| path.ends_with(name));
    while !is_there("price-list.csv") {
        assert!(Instant::now() < end, "the file never came");
        chat.look().await;
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    chat.click("Send files").await.unwrap();
    assert!(chat.own.web.sent_to("/uploaded")[0].body.contains("the words of the report"));
    chat.end().await;
}

fn walk(folder: &std::path::Path) -> Vec<String> {
    let mut all = Vec::new();
    for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        match entry.path() {
            path if path.is_dir() => all.extend(walk(&path)),
            path => all.push(path.display().to_string()),
        }
    }
    all
}

async fn an_agent_scrolls_waits_and_goes_back(stage: Stage) {
    let chat = Chat::new(&stage, Level::Full, Said::Yes);
    chat.open("http://shop.test/").await;
    chat.in_page("document.body.style.height = '5000px'").await;
    chat.run(Action::Scroll { tab: None, element: None, direction: Direction::Down, pages: 1 }).await.unwrap();
    assert!(chat.in_page("scrollY").await.as_f64().unwrap() > 0.0);
    chat.in_page("setTimeout(() => { document.getElementById('said').textContent = 'Ready now'; }, 700)").await;
    let wait = Action::Wait { tab: None, text: Some("Ready now".into()), gone: false, seconds: 10 };
    assert!(chat.run(wait).await.unwrap().notes.is_empty());
    chat.open("http://shop.test/arrived").await;
    let back = chat.run(Action::Go { tab: None, to: Move::Back }).await.unwrap();
    assert!(back.url == "http://shop.test/", "{}", back.url);
    chat.end().await;
}

/// Every click there is asked about, at every level, and nothing happens while the user has the page.
async fn where_the_user_is_signed_in_the_agent_asks(stage: Stage) {
    let chat = Chat::signed_in(&stage, Level::Full, Said::Yes, Some("http://shop.test/"));
    chat.open("http://shop.test/swap").await;
    assert_eq!(chat.rules(), [Rule::Visit], "at every level");
    chat.says(Said::No);
    chat.browsers.take("t1");
    let left = tokio::time::timeout(Duration::from_millis(300), chat.click("Search")).await;
    assert!(left.is_err(), "the agent waits as long as the user has the page: {left:?}");
    chat.browsers.give_back("t1");
    assert_eq!(chat.click("Search").await, Err(BrowserError::Refused));
    assert_eq!(chat.rules(), [Rule::SignedIn]);
    assert_eq!(chat.in_page("document.getElementById('said').textContent").await, "");
    let hand = Action::HandOver { tab: None, reason: Reason::SignIn };
    let asked = tokio::time::timeout(Duration::from_millis(300), chat.run(hand)).await;
    assert!(asked.is_err(), "it waits for the user: {asked:?}");
    chat.end().await;
}
