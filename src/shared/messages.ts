import type { ChatMessage } from './types';
import type { SessionState } from './session';
import type { RecordingQuality } from '../recorder/quality';
import type { ChatPlacementMode } from '../overlay/placement';

// Popup -> background
export interface GetStateRequest {
  target: 'background';
  type: 'GET_STATE';
}
export interface StartRequest {
  target: 'background';
  type: 'START';
  streamId: string;
  tabId: number;
  channel: string;
  quality?: RecordingQuality;
  chatPlacement?: ChatPlacementMode;
}
export interface StartHlsRequest {
  target: 'background';
  type: 'START_HLS';
  channel: string;
  quality?: RecordingQuality;
  chatPlacement?: ChatPlacementMode;
}
export interface StopRequest {
  target: 'background';
  type: 'STOP';
}
export interface RetrySaveRequest {
  target: 'background';
  type: 'RETRY_SAVE';
}
export interface DiscardRequest {
  target: 'background';
  type: 'DISCARD';
}
export interface SetAutoRecordRequest {
  target: 'background';
  type: 'SET_AUTO_RECORD';
  enabled: boolean;
  channel: string;
}
export type BackgroundRequest =
  | GetStateRequest
  | StartRequest
  | StartHlsRequest
  | StopRequest
  | RetrySaveRequest
  | DiscardRequest
  | SetAutoRecordRequest;

export interface GetStateResponse {
  state: SessionState;
}
export interface OkResponse {
  ok: boolean;
  error?: string;
}

// Background -> offscreen
export interface OffscreenStartMessage {
  target: 'offscreen';
  type: 'OFFSCREEN_START';
  sessionId: string;
  streamId: string;
  tabId: number;
  channel: string;
  startedAt: number;
  quality?: RecordingQuality;
  chatPlacement?: ChatPlacementMode;
}
export interface OffscreenStartHlsMessage {
  target: 'offscreen';
  type: 'OFFSCREEN_START_HLS';
  sessionId: string;
  channel: string;
  startedAt: number;
  quality?: RecordingQuality;
  chatPlacement?: ChatPlacementMode;
  /** Twitch OAuth token from the local auth-token cookie (Twitch Turbo/subs remove ads). */
  oauthToken?: string;
}
export interface OffscreenStopMessage {
  target: 'offscreen';
  type: 'OFFSCREEN_STOP';
}
export interface OffscreenRetrySaveMessage {
  target: 'offscreen';
  type: 'OFFSCREEN_RETRY_SAVE';
}
export interface OffscreenSaveDoneMessage {
  target: 'offscreen';
  type: 'OFFSCREEN_SAVE_DONE';
}
export interface OffscreenSaveFailedMessage {
  target: 'offscreen';
  type: 'OFFSCREEN_SAVE_FAILED';
}
export interface OffscreenDiscardMessage {
  target: 'offscreen';
  type: 'OFFSCREEN_DISCARD';
}
export interface OffscreenTriggerDownloadMessage {
  target: 'offscreen';
  type: 'OFFSCREEN_TRIGGER_DOWNLOAD';
}
// Content -> offscreen
export interface ChatMessageToOffscreen {
  target: 'offscreen';
  type: 'CHAT_MESSAGE';
  sessionId: string;
  message: ChatMessage;
}
export type OffscreenIncoming =
  | OffscreenStartMessage
  | OffscreenStartHlsMessage
  | OffscreenStopMessage
  | OffscreenRetrySaveMessage
  | OffscreenSaveDoneMessage
  | OffscreenSaveFailedMessage
  | OffscreenDiscardMessage
  | OffscreenTriggerDownloadMessage
  | ChatMessageToOffscreen;

// Offscreen -> background
export interface RecTrackEndedMessage {
  target: 'background';
  type: 'REC_TRACK_ENDED';
  sessionId: string;
  /** "error" for fatal HLS error / stall; absent for a normal stream end. */
  reason?: 'ended' | 'error';
}
export interface RecSaveReadyMessage {
  target: 'background';
  type: 'REC_SAVE_READY';
  sessionId: string;
  blobUrl: string;
  filename: string;
  size: number;
}
export interface RecErrorMessage {
  target: 'background';
  type: 'REC_ERROR';
  sessionId: string;
  message: string;
}
export type OffscreenNotification = RecTrackEndedMessage | RecSaveReadyMessage | RecErrorMessage;

// Content -> background
export interface ChatPageLeavingNotification {
  target: 'background';
  type: 'CHAT_PAGE_LEAVING';
  sessionId: string;
}

// Background -> content (chrome.tabs.sendMessage)
export interface ChatStartMessage {
  type: 'CHAT_START';
  sessionId: string;
}
export interface ChatStopMessage {
  type: 'CHAT_STOP';
}
