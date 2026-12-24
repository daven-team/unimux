//! The workflows of the gallery, as the renderer hands them to the editor (`test/starter-gallery.test.ts` keeps the file).
use unimux_routines::{Step, Trigger, Workflow, parse_outputs, validate_workflow};

#[test]
fn the_app_accepts_the_workflows_of_the_gallery() {
    let text = include_str!("../../../../test/fixtures/starter-workflows.json");
    let workflows: Vec<Workflow> = serde_json::from_str(text).unwrap();
    assert!(!workflows.is_empty());
    for w in workflows {
        assert_eq!(validate_workflow(&w), Ok(()), "{}", w.id);
        assert_eq!(w.trigger, Trigger::Manual);
        for step in &w.steps {
            assert!(matches!(step, Step::Prompt { .. } | Step::Condition { .. } | Step::Approval { .. }), "{}", w.id);
            // Every prompt declares what the next steps use.
            if let Step::Prompt { outputs, .. } = step {
                assert!(!parse_outputs(outputs).unwrap().is_empty());
            }
        }
    }
}
