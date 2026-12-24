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
        check_steps(&w.id, &w.steps);
    }
}

fn check_steps(workflow: &str, steps: &[Step]) {
    for step in steps {
        match step {
            // Every prompt declares what the next steps use.
            Step::Prompt { outputs, .. } => assert!(!parse_outputs(outputs).unwrap().is_empty()),
            Step::Branch { then_steps, else_steps, .. } => [then_steps, else_steps].iter().for_each(|s| check_steps(workflow, s)),
            step => assert!(!matches!(step, Step::Script { .. }), "{workflow}"),
        }
    }
}
