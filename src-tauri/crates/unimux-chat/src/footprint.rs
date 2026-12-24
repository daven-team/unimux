//! How many bytes a session's buffers hold, for `ChatService::session_footprint`. Texts count by capacity, so a buffer that
//! was made larger than it needs shows; JSON values and requests count by their serialized length.

use std::io::{self, Write};

use serde::Serialize;

use crate::event::{ChatItem, ChatMedia, FileChangeEntry, ItemBody, QueuedMessage};

/// The length of `value` as JSON.
pub(crate) fn serialized(value: &impl Serialize) -> usize {
    struct Count(usize);
    impl Write for Count {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0 += bytes.len();
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let mut count = Count(0);
    let _ = serde_json::to_writer(&mut count, value);
    count.0
}

pub(crate) fn item(item: &ChatItem) -> usize {
    size_of::<ChatItem>() + item.id.0.capacity() + item.turn_id.0.capacity() + body(&item.body)
}

/// The heap of `body`.
pub(crate) fn body(body: &ItemBody) -> usize {
    let body_bytes = match body {
        ItemBody::AgentMessage { text, .. } | ItemBody::Reasoning { text } => text.capacity(),
        ItemBody::Command { command, cwd, output_tail, .. } => command.capacity() + cwd.capacity() + output_tail.capacity(),
        ItemBody::FileChange { changes } => changes.iter().map(change).sum(),
        ItemBody::ToolCall { server, name, input_summary, result_summary, action, .. } => {
            let optional = |text: &Option<String>| text.as_ref().map_or(0, String::capacity);
            optional(server)
                + name.capacity()
                + input_summary.capacity()
                + optional(result_summary)
                + action.as_ref().map_or(0, |a| a.kind.capacity() + optional(&a.path))
        }
        // Short texts.
        ItemBody::WebSearch { .. } | ItemBody::Plan { .. } | ItemBody::Subagent { .. } | ItemBody::Question { .. } => {
            serialized(body)
        }
        ItemBody::Media { caption, .. } => caption.as_ref().map_or(0, String::capacity),
    };
    body_bytes + body.media().iter().map(media).sum::<usize>()
}

pub(crate) fn change(change: &FileChangeEntry) -> usize {
    let old_path = change.old_path.as_ref().map_or(0, String::capacity);
    size_of::<FileChangeEntry>() + change.path.capacity() + old_path + change.unified_diff.capacity()
}

fn media(media: &ChatMedia) -> usize {
    size_of::<ChatMedia>() + serialized(media)
}

pub(crate) fn queued(message: &QueuedMessage) -> usize {
    let attachments: usize = message
        .attachments
        .iter()
        .map(|a| size_of_val(a) + a.path.capacity() + a.media.iter().chain(&a.small).map(media).sum::<usize>())
        .sum();
    let unseen: usize = message.unseen.iter().map(|id| size_of_val(id) + id.0.capacity()).sum();
    size_of::<QueuedMessage>() + message.id.capacity() + message.text.capacity() + attachments + unseen
}
