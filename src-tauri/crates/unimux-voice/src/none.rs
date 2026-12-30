//! The voice of a build without one: every call answers [`Fault::NoEngine`].

use std::sync::Arc;

use futures::future::{BoxFuture, ready};

use crate::{
    Engine, Fault, HearModel, Heard, HeardText, Pack, PackState, PackStatus, Say, Shelf, Sound, Speech, VoiceStatus, bytes_of,
};

pub struct NoShelf;
pub struct NoEngine;

fn none<T: Send + 'static>() -> BoxFuture<'static, Result<T, Fault>> {
    Box::pin(ready(Err(Fault::NoEngine)))
}

impl Shelf for NoShelf {
    fn status(&self) -> VoiceStatus {
        let absent = |id| PackStatus { id, bytes: bytes_of(id), done: 0, state: PackState::Absent, fault: None };
        VoiceStatus { packs: Pack::ALL.map(absent).to_vec(), is_there: false, languages: Vec::new() }
    }
    fn watch(&self, _: Arc<dyn Fn(VoiceStatus) + Send + Sync>) {}
    fn fetch(&self, _: Pack) -> BoxFuture<'_, Result<(), Fault>> {
        none()
    }
    fn cancel(&self, _: Pack) {}
    fn remove(&self, _: Pack) -> Result<(), Fault> {
        Err(Fault::NoEngine)
    }
}

impl Engine for NoEngine {
    fn warm(&self, _: HearModel, _: bool, _: Speech) -> BoxFuture<'_, Result<(), Fault>> {
        none()
    }
    fn open(&self, _: u64, _: HearModel, _: Speech) -> BoxFuture<'_, Result<(), Fault>> {
        none()
    }
    fn feed(&self, _: u64, _: Vec<i16>) -> BoxFuture<'_, Result<Heard, Fault>> {
        none()
    }
    fn hear(&self, _: u64, _: Speech) -> BoxFuture<'_, Result<HeardText, Fault>> {
        none()
    }
    fn forget(&self, _: u64) {}
    fn say(&self, _: Say) -> BoxFuture<'_, Result<Sound, Fault>> {
        none()
    }
    fn hush(&self, _: u64) {}
    fn close(&self, _: u64) {}
}
