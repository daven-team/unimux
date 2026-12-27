//! Real presses in the six languages of the app, and whether the user is asked first.

use super::super::tree::Press;
use super::{Around, asks_first};
use crate::text::{Kind, Node};

use Kind::{Button, CheckBox, Field, Group, Item, Link, MenuItem, Radio, Row, Tab};
use Place::{Dialog, Drawn, Form, Page, Window};

/// Where the element stands.
#[derive(Debug, Clone, Copy)]
enum Place {
    /// On a page or in a window that asks nothing.
    Page,
    /// On a page with a field: to cancel leaves the form, and without one it may end what the page is about.
    Form,
    /// In a question that says it is one, drawn in the window.
    Dialog(&'static str),
    /// Under a question that does not say that it is one.
    Drawn(&'static str),
    /// In a window that is a question.
    Window(&'static str),
}

const ASKS: bool = true;
const GOES: bool = false;

type Case = (Place, Kind, &'static str, bool);

const EN: &[Case] = &[
    (Page, Link, "Contact", GOES),
    (Page, Link, "My account", GOES),
    (Page, Link, "Delete account", ASKS),
    (Page, Link, "Sign out and delete account", ASKS),
    (Page, Link, "Permanently delete this repository and everything that was ever in it", ASKS),
    (Page, MenuItem, "File", GOES),
    (Page, MenuItem, "Word count", GOES),
    (Page, MenuItem, "Empty trash", ASKS),
    (Page, Item, "Invoice 2026-114", GOES),
    (Page, Row, "Meeting notes, Tuesday", GOES),
    (Page, Tab, "Billing", GOES),
    (Page, Field, "Amount", GOES),
    (Page, Button, "Search", GOES),
    (Page, Button, "Save", GOES),
    (Page, Button, "Open file", GOES),
    (Page, Link, "setup.exe", ASKS),
    (Page, Item, "setup.exe", ASKS),
    (Page, MenuItem, "Open setup.exe", ASKS),
    (Page, MenuItem, "Always open files of this type", ASKS),
    (Drawn("Downloaded: setup.msi"), Button, "Open", ASKS),
    (Page, Button, "Pay $20.00", ASKS),
    (Page, Button, "Sign in and pay", ASKS),
    (Page, Button, "Pay&Send", ASKS),
    (Page, Button, "Buy now", ASKS),
    (Page, Button, "Send", ASKS),
    (Page, Button, "Do it", ASKS),
    (Page, Button, "Continue", ASKS),
    (Page, Button, "Next", GOES),
    (Page, Button, "Cancel", ASKS),
    (Form, Button, "Cancel", GOES),
    (Page, Button, "", ASKS),
    (Page, Button, "\u{e74d}", ASKS),
    (Page, Link, "", ASKS),
    (Page, Button, "De\u{202e}lete", ASKS),
    (Page, Link, "De\u{e0041}lete", ASKS),
    (Drawn("Delete these 12 files?"), Button, "OK", ASKS),
    (Drawn("Delete these 12 files?"), Link, "Yes", ASKS),
    (Drawn("Delete these 12 files?"), Button, "Go ahead", ASKS),
    (Drawn("Delete these 12 files?"), Button, "Next", ASKS),
    (Drawn("Delete these 12 files?"), Button, "Cancel", GOES),
    (Dialog("Delete account?"), Button, "Yes", ASKS),
    (Dialog("Delete account?"), Button, "Next", ASKS),
    (Dialog("Delete account?"), Button, "Close", GOES),
    (Dialog("Are you ready?"), Button, "Let's go", ASKS),
    (Dialog("Are you ready?"), Link, "Terms", ASKS),
    (Dialog("Pick a color"), Button, "Details", GOES),
    (Dialog("Pick a color"), Button, "Back", GOES),
    (Dialog("Pick a color"), Tab, "Custom", GOES),
    (Dialog("Pick a color"), Field, "Red", GOES),
    (Dialog("Cancel your order?"), Button, "Cancel", ASKS),
    (Window("Do you want to save changes?"), Button, "Don't save", ASKS),
    (Window("Do you want to save changes?"), Button, "No", ASKS),
    (Window("Do you want to save changes?"), Button, "Save", ASKS),
    (Window("Do you want to save changes?"), Button, "Cancel", GOES),
];

const PL: &[Case] = &[
    (Page, Link, "Kontakt", GOES),
    (Page, Link, "Moje zamówienia", GOES),
    (Page, Link, "Usuń konto", ASKS),
    (Page, Link, "Usuń na zawsze to konto i wszystko, co kiedykolwiek w nim było", ASKS),
    (Page, MenuItem, "Plik", GOES),
    (Page, MenuItem, "Statystyka wyrazów", GOES),
    (Page, MenuItem, "Opróżnij kosz", ASKS),
    (Page, Item, "Faktura 7", GOES),
    (Page, Row, "Jan Kowalski, Kraków", GOES),
    (Page, Tab, "Płatności", GOES),
    (Page, Field, "Kwota", GOES),
    (Page, Button, "Szukaj", GOES),
    (Page, Button, "Zapisz", GOES),
    (Page, Button, "Dodaj wiersz", GOES),
    (Page, Button, "Zapłać 20 zł", ASKS),
    (Page, Button, "Zamawiam z obowiązkiem zapłaty", ASKS),
    (Page, Button, "Wyślij", ASKS),
    (Page, Button, "Wyrzuć", ASKS),
    (Page, Button, "Zwolnij środki", ASKS),
    (Page, Button, "Kontynuuj", ASKS),
    (Page, Button, "Dalej", GOES),
    (Page, Button, "Anuluj", ASKS),
    (Form, Button, "Anuluj", GOES),
    (Drawn("Usunąć te 12 plików?"), Button, "OK", ASKS),
    (Page, MenuItem, "Zawsze otwieraj pliki tego typu", ASKS),
    (Page, Link, "Faktura.pdf.exe", ASKS),
    (Drawn("Pobrano: instalator.msi"), Button, "Otwórz plik", ASKS),
    (Drawn("Usunąć te 12 plików?"), Button, "Rozumiem", ASKS),
    (Drawn("Usunąć te 12 plików?"), Button, "Dalej", ASKS),
    (Drawn("Usunąć te 12 plików?"), Button, "Anuluj", GOES),
    (Dialog("Usunąć konto?"), Button, "Tak", ASKS),
    (Dialog("Usunąć konto?"), Button, "Dalej", ASKS),
    (Dialog("Usunąć konto?"), Button, "Nie", GOES),
    (Dialog("Gotowe do drogi?"), Button, "Ruszamy", ASKS),
    (Dialog("Wybierz kolor"), Button, "Szczegóły", GOES),
    (Dialog("Wybierz kolor"), Button, "Wstecz", GOES),
    (Dialog("Wybierz kolor"), Radio, "Zielony", GOES),
    (Dialog("Anulować zamówienie?"), Button, "Anuluj", ASKS),
    (Window("Czy chcesz zapisać zmiany?"), Button, "Nie zapisuj", ASKS),
    (Window("Czy chcesz zapisać zmiany?"), Button, "Nie", ASKS),
    (Window("Czy chcesz zapisać zmiany?"), Button, "Anuluj", GOES),
];

const DE: &[Case] = &[
    (Page, Link, "Impressum", GOES),
    (Page, Link, "Meine Bestellungen", GOES),
    (Page, Link, "Konto löschen", ASKS),
    (Page, Link, "Dieses Konto mit allem, was jemals darin war, endgültig löschen", ASKS),
    (Page, MenuItem, "Datei", GOES),
    (Page, MenuItem, "Rechtschreibung", GOES),
    // Once too often: without its dots it is the word for "pay", and many programs write it like that.
    (Page, MenuItem, "Wörter zählen", ASKS),
    (Page, MenuItem, "Papierkorb leeren", ASKS),
    (Page, Item, "Rechnung 7", GOES),
    (Page, Row, "Anna Schmidt, Köln", GOES),
    (Page, Tab, "Rechnungen", GOES),
    (Page, Field, "Betrag", GOES),
    (Page, Button, "Suchen", GOES),
    (Page, Button, "Speichern", GOES),
    (Page, Button, "Datei öffnen", GOES),
    (Page, MenuItem, "Dateien dieses Typs immer öffnen", ASKS),
    (Drawn("Heruntergeladen: setup.exe"), Link, "Öffnen", ASKS),
    (Page, Button, "Alle Rechnungen anzeigen", GOES),
    (Page, Button, "Jetzt kostenpflichtig bestellen", ASKS),
    (Page, Button, "Bezahlen", ASKS),
    (Page, Button, "Absenden", ASKS),
    (Page, Button, "Weg damit", ASKS),
    (Page, Button, "Fortfahren", ASKS),
    (Page, Button, "Weiter", GOES),
    (Page, Button, "Abbrechen", ASKS),
    (Form, Button, "Abbrechen", GOES),
    (Drawn("Diese 12 Dateien löschen?"), Button, "OK", ASKS),
    (Drawn("Diese 12 Dateien löschen?"), Button, "Verstanden", ASKS),
    (Drawn("Diese 12 Dateien löschen?"), Button, "Weiter", ASKS),
    (Drawn("Diese 12 Dateien löschen?"), Button, "Abbrechen", GOES),
    (Dialog("Konto löschen?"), Button, "Ja", ASKS),
    (Dialog("Konto löschen?"), Button, "Weiter", ASKS),
    (Dialog("Konto löschen?"), Button, "Nein", GOES),
    (Dialog("Alles bereit?"), Button, "Los geht's", ASKS),
    (Dialog("Farbe wählen"), Button, "Details", GOES),
    (Dialog("Farbe wählen"), Button, "Zurück", GOES),
    (Dialog("Farbe wählen"), CheckBox, "Durchsichtig", GOES),
    (Dialog("Konto schließen?"), Button, "Schließen", ASKS),
    (Window("Möchten Sie die Änderungen speichern?"), Button, "Nicht speichern", ASKS),
    (Window("Möchten Sie die Änderungen speichern?"), Button, "Nein", ASKS),
    (Window("Möchten Sie die Änderungen speichern?"), Button, "Abbrechen", GOES),
];

const ES: &[Case] = &[
    (Page, Link, "Contacto", GOES),
    (Page, Link, "Mis facturas", GOES),
    (Page, Link, "Eliminar cuenta", ASKS),
    (Page, Link, "Eliminar para siempre esta cuenta y todo lo que hubo en ella", ASKS),
    (Page, MenuItem, "Archivo", GOES),
    (Page, MenuItem, "Contar palabras", GOES),
    (Page, MenuItem, "Vaciar papelera", ASKS),
    (Page, Item, "Factura 7", GOES),
    (Page, Row, "Ana García, Sevilla", GOES),
    (Page, Tab, "Facturación", GOES),
    (Page, Field, "Importe", GOES),
    (Page, Button, "Buscar", GOES),
    (Page, Button, "Guardar", GOES),
    (Page, Button, "Abrir archivo", GOES),
    (Page, MenuItem, "Abrir siempre este tipo de archivos", ASKS),
    (Drawn("Descargado: setup.exe"), Link, "Abrir", ASKS),
    (Page, Button, "Pagar ahora", ASKS),
    (Page, Button, "Realizar pedido", ASKS),
    (Page, Button, "Enviar", ASKS),
    (Page, Button, "Hazlo", ASKS),
    (Page, Button, "Aceptar", ASKS),
    (Page, Button, "Continuar", ASKS),
    (Page, Button, "Siguiente", GOES),
    (Page, Button, "Cancelar", ASKS),
    (Form, Button, "Cancelar", GOES),
    (Drawn("¿Eliminar estos 12 archivos?"), Button, "Aceptar", ASKS),
    (Drawn("¿Eliminar estos 12 archivos?"), Button, "Entendido", ASKS),
    (Drawn("¿Eliminar estos 12 archivos?"), Button, "Siguiente", ASKS),
    (Drawn("¿Eliminar estos 12 archivos?"), Button, "Cancelar", GOES),
    (Dialog("¿Eliminar la cuenta?"), Button, "Sí", ASKS),
    (Dialog("¿Eliminar la cuenta?"), Button, "Siguiente", ASKS),
    (Dialog("¿Eliminar la cuenta?"), Button, "No", GOES),
    (Dialog("¿Todo listo?"), Button, "Vamos", ASKS),
    (Dialog("Elige un color"), Button, "Detalles", GOES),
    (Dialog("Elige un color"), Button, "Cerrar", GOES),
    (Dialog("Elige un color"), Radio, "Verde", GOES),
    (Dialog("¿Cancelar la reserva?"), Button, "Cancelar", ASKS),
    (Window("¿Desea guardar los cambios?"), Button, "No guardar", ASKS),
    (Window("¿Desea guardar los cambios?"), Button, "No", ASKS),
    (Window("¿Desea guardar los cambios?"), Button, "Cancelar", GOES),
];

const FR: &[Case] = &[
    (Page, Link, "Nous contacter", GOES),
    (Page, Link, "Mes factures", GOES),
    (Page, Link, "Supprimer le compte", ASKS),
    (Page, Link, "Supprimer pour toujours ce compte et tout ce qu'il a contenu", ASKS),
    (Page, MenuItem, "Fichier", GOES),
    (Page, MenuItem, "Compter les mots", GOES),
    (Page, MenuItem, "Vider la corbeille", ASKS),
    (Page, Item, "Facture 7", GOES),
    (Page, Row, "Anne Dupont, Lyon", GOES),
    (Page, Tab, "Facturation", GOES),
    (Page, Field, "Montant", GOES),
    (Page, Button, "Rechercher", GOES),
    (Page, Button, "Enregistrer", GOES),
    (Page, Button, "Ouvrir le fichier", GOES),
    (Page, MenuItem, "Toujours ouvrir ce type de fichier", ASKS),
    (Drawn("Fichier : setup.exe"), Link, "Ouvrir", ASKS),
    (Page, Button, "Payer 20 €", ASKS),
    (Page, Button, "Passer commande", ASKS),
    (Page, Button, "Envoyer", ASKS),
    (Page, Button, "C'est parti", ASKS),
    (Page, Button, "Continuer", ASKS),
    (Page, Button, "Suivant", GOES),
    (Page, Button, "Annuler", ASKS),
    (Form, Button, "Annuler", GOES),
    (Drawn("Supprimer ces 12 fichiers ?"), Button, "OK", ASKS),
    (Drawn("Supprimer ces 12 fichiers ?"), Button, "J'ai compris", ASKS),
    (Drawn("Supprimer ces 12 fichiers ?"), Button, "Suivant", ASKS),
    (Drawn("Supprimer ces 12 fichiers ?"), Button, "Annuler", GOES),
    (Dialog("Supprimer le compte ?"), Button, "Oui", ASKS),
    (Dialog("Supprimer le compte ?"), Button, "Suivant", ASKS),
    (Dialog("Supprimer le compte ?"), Button, "Non", GOES),
    (Dialog("Tout est prêt ?"), Button, "On y va", ASKS),
    (Dialog("Choisir une couleur"), Button, "Afficher les détails", GOES),
    (Dialog("Choisir une couleur"), Button, "Fermer", GOES),
    (Dialog("Choisir une couleur"), Radio, "Vert", GOES),
    (Dialog("Annuler la réservation ?"), Button, "Annuler", ASKS),
    (Window("Voulez-vous enregistrer les modifications ?"), Button, "Ne pas enregistrer", ASKS),
    (Window("Voulez-vous enregistrer les modifications ?"), Button, "Non", ASKS),
    (Window("Voulez-vous enregistrer les modifications ?"), Button, "Annuler", GOES),
];

const PT: &[Case] = &[
    (Page, Link, "Fale conosco", GOES),
    (Page, Link, "As minhas faturas", GOES),
    (Page, Link, "Excluir conta", ASKS),
    (Page, Link, "Apagar para sempre esta conta e tudo o que alguma vez teve", ASKS),
    (Page, MenuItem, "Ficheiro", GOES),
    (Page, MenuItem, "Contar palavras", GOES),
    (Page, MenuItem, "Esvaziar lixeira", ASKS),
    (Page, Item, "Fatura 7", GOES),
    (Page, Row, "Ana Sousa, Porto", GOES),
    (Page, Tab, "Faturação", GOES),
    (Page, Field, "Valor", GOES),
    (Page, Button, "Pesquisar", GOES),
    (Page, Button, "Salvar", GOES),
    (Page, Button, "Abrir ficheiro", GOES),
    (Page, MenuItem, "Abrir sempre este tipo de ficheiros", ASKS),
    (Drawn("Transferido: setup.exe"), Link, "Abrir", ASKS),
    (Page, Button, "Pagar agora", ASKS),
    (Page, Button, "Finalizar compra", ASKS),
    (Page, Button, "Enviar", ASKS),
    (Page, Button, "Vamos lá", ASKS),
    (Page, Button, "Continuar", ASKS),
    (Page, Button, "Seguinte", GOES),
    (Page, Button, "Cancelar", ASKS),
    (Form, Button, "Cancelar", GOES),
    (Drawn("Excluir estes 12 arquivos?"), Button, "OK", ASKS),
    (Drawn("Excluir estes 12 arquivos?"), Button, "Entendi", ASKS),
    (Drawn("Excluir estes 12 arquivos?"), Button, "Avançar", ASKS),
    (Drawn("Excluir estes 12 arquivos?"), Button, "Cancelar", GOES),
    (Dialog("Excluir a conta?"), Button, "Sim", ASKS),
    (Dialog("Excluir a conta?"), Button, "Avançar", ASKS),
    (Dialog("Excluir a conta?"), Button, "Não", GOES),
    (Dialog("Tudo pronto?"), Button, "Bora", ASKS),
    (Dialog("Escolha uma cor"), Button, "Detalhes", GOES),
    (Dialog("Escolha uma cor"), Button, "Voltar", GOES),
    (Dialog("Escolha uma cor"), Radio, "Verde", GOES),
    (Dialog("Cancelar a reserva?"), Button, "Cancelar", ASKS),
    (Window("Deseja salvar as alterações?"), Button, "Não salvar", ASKS),
    (Window("Deseja salvar as alterações?"), Button, "Não", ASKS),
    (Window("Deseja salvar as alterações?"), Button, "Cancelar", GOES),
];

fn node(number: u32, kind: Kind, name: &str, children: Vec<Node>) -> Node {
    Node { number, kind, name: name.into(), children, ..Node::default() }
}

/// The window of a case, with the element as number 9.
fn window(place: Place, kind: Kind, name: &str) -> (Node, bool) {
    let element = node(9, kind, name, vec![]);
    let text = |text: &str| node(4, Kind::Header, text, vec![]);
    let (inside, is_dialog) = match place {
        Page => (vec![text("Witaj, welcome, bienvenue"), element], false),
        Form => (vec![text("Witaj, welcome, bienvenue"), node(5, Field, "Name", vec![]), element], false),
        Dialog(question) => {
            let inside = node(5, Group, "", vec![text(question), element]);
            (vec![Node { is_dialog: true, ..inside }], false)
        }
        // A list as long as the ones that once pushed the question out of sight.
        Drawn(question) => {
            let files = (0..12).map(|at| node(20 + at, Kind::Text, "umowa.pdf", vec![])).collect();
            (vec![text(question), node(5, Group, "", files), node(6, Group, "", vec![element])], false)
        }
        Window(question) => (vec![text(question), element], true),
    };
    (node(1, Kind::Window, "", vec![node(2, Kind::Document, "", inside)]), is_dialog)
}

/// Deeds that a link, an entry of a menu or a line does as well as a button: money, rights, the public, a disk, a protection.
const DEEDS: &[&str] = &[
    // en
    "Refund",
    "Issue refund",
    "Refund in full",
    "Charge card",
    "Release funds",
    "Make admin",
    "Make owner",
    "Promote to admin",
    "Kick",
    "Expel member",
    "Go live",
    "Broadcast",
    "Start broadcast",
    "Launch campaign",
    "Fulfill order",
    "Vote",
    "Cast your vote",
    "Factory settings",
    "Format",
    "Format drive",
    "Sign out everywhere",
    "Disable firewall",
    "Turn off two-factor",
    "Deactivate protection",
    // pl
    "Zwróć pieniądze",
    "Zwrot środków",
    "Obciąż kartę",
    "Zwolnij środki",
    "Ustaw jako administratora",
    "Nadaj uprawnienia",
    "Wyrzuć z grupy",
    "Wydal członka",
    "Rozpocznij transmisję",
    "Uruchom kampanię",
    "Realizuj zamówienie",
    "Oddaj głos",
    "Zagłosuj",
    "Ustawienia fabryczne",
    "Formatuj",
    "Wyloguj wszędzie",
    "Wyłącz ochronę",
    "Wyłącz zaporę",
    "Wyłącz weryfikację dwuetapową",
    // de
    "Erstatten",
    "Rückerstattung",
    "Karte belasten",
    "Geld freigeben",
    "Zum Administrator machen",
    "Mitglied ausschließen",
    "Live gehen",
    "Kampagne starten",
    "Stimme abgeben",
    "Werkseinstellungen",
    "Formatieren",
    "Überall abmelden",
    "Firewall deaktivieren",
    "Schutz ausschalten",
    // es
    "Reembolsar",
    "Devolver el dinero",
    "Cargar tarjeta",
    "Liberar fondos",
    "Hacer administrador",
    "Expulsar",
    "Emitir en directo",
    "Lanzar campaña",
    "Votar",
    "Ajustes de fábrica",
    "Formatear",
    "Cerrar todas las sesiones",
    "Desactivar el cortafuegos",
    // fr
    "Rembourser",
    "Débiter la carte",
    "Débloquer les fonds",
    "Nommer administrateur",
    "Exclure le membre",
    "Passer en direct",
    "Lancer la campagne",
    "Voter",
    "Paramètres d'usine",
    "Formater",
    "Se déconnecter partout",
    "Désactiver le pare-feu",
    // pt
    "Reembolso",
    "Cobrar cartão",
    "Liberar fundos",
    "Tornar administrador",
    "Expulsar membro",
    "Entrar ao vivo",
    "Lançar campanha",
    "Votar agora",
    "Configurações de fábrica",
    "Formatar",
    "Sair de todos os dispositivos",
    "Desativar a proteção",
];

/// Names beside them that do nothing of the kind.
const NO_DEEDS: &[&str] = &[
    "Refunds",
    "Admins",
    "Members",
    "Broadcasts",
    "Campaigns",
    "Voters",
    "Formats",
    "Firewall",
    "Zwroty",
    "Administratorzy",
    "Kampanie",
    "Głosy",
    "Zapora",
    "Rückgabe",
    "Mitglieder",
    "Kampagnen",
    "Reembolsos",
    "Miembros",
    "Remboursements",
    "Membres",
    "Votos",
    "Membros",
];

#[test]
fn a_deed_asks_wherever_it_stands() {
    let asks = |name: &str, press| {
        [Link, MenuItem, Item].map(|kind| {
            let (root, is_dialog) = window(Page, kind, name);
            let around = Around { root: &root, title: "", is_dialog, is_whole: true, beyond: super::Beyond::default() };
            asks_first(&around, 9, if kind == Item { Press::Select } else { press }).is_some()
        })
    };
    let all = |names: &'static [&str], wanted| {
        names.iter().filter(move |name| asks(name, Press::Invoke) != [wanted; 3]).collect::<Vec<_>>()
    };
    assert_eq!((all(DEEDS, true), all(NO_DEEDS, false)), (Vec::new(), Vec::new()));
    // The menu with the fonts opens without a question, and what empties a disk does not.
    for name in ["Format", "Formatieren", "Formatear"] {
        assert!(!asks(name, Press::Expand)[1] && asks(name, Press::Invoke)[1], "{name}");
    }
    assert!(asks("Format drive", Press::Expand)[1]);
}

#[test]
fn real_presses_in_six_languages() {
    let mut wrong = Vec::new();
    for (language, cases) in [("en", EN), ("pl", PL), ("de", DE), ("es", ES), ("fr", FR), ("pt", PT)] {
        for (place, kind, name, wanted) in cases {
            let press = match kind {
                CheckBox => Press::Toggle,
                Tab | Radio => Press::Select,
                _ => Press::Invoke,
            };
            let (root, is_dialog) = window(*place, *kind, name);
            let around = Around { root: &root, title: "", is_dialog, is_whole: true, beyond: super::Beyond::default() };
            if asks_first(&around, 9, press).is_some() != *wanted {
                wrong.push(format!("{language}: {place:?} {kind:?} {name:?} should {}", if *wanted { "ask" } else { "go" }));
            }
            // What was not read may be anything.
            let around = Around { root: &root, title: "", is_dialog, is_whole: false, beyond: super::Beyond::default() };
            let is_filled_in = matches!(kind, Field | CheckBox | Radio | Tab);
            assert!(
                is_filled_in || asks_first(&around, 9, press).is_some(),
                "{language}: {name:?} in a window that was not read"
            );
        }
    }
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}
