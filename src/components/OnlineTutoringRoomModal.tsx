import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Video,
  VideoOff,
  Mic,
  MicOff,
  PhoneOff,
  Radio,
  Clock,
  Edit3,
  MonitorUp,
  Eraser,
  Trash2,
  Grid,
  Download,
  Lock,
  Unlock,
  Camera,
  RefreshCw,
  AlertCircle,
} from 'lucide-react';
import { SupportedLanguage, OnlineTutoringAssignment, OnlineTutoringSessionRecord } from '../types';
import { syncManager } from '../utils/syncManager';

interface OnlineTutoringRoomModalProps {
  isOpen: boolean;
  onClose: () => void;
  assignment: OnlineTutoringAssignment;
  currentUser: {
    id: string;
    role: 'admin' | 'tutor' | 'parent';
    name: string;
    email?: string;
  };
  language?: SupportedLanguage;
  onSaveSessionRecord?: (record: OnlineTutoringSessionRecord) => void;
  showToast: (type: 'success' | 'error' | 'info', message: string, title?: string) => void;
}

export const OnlineTutoringRoomModal: React.FC<OnlineTutoringRoomModalProps> = ({
  isOpen,
  onClose,
  assignment,
  currentUser,
  language = 'en',
  onSaveSessionRecord,
  showToast,
}) => {
  if (!isOpen) return null;

  const roomId = assignment.roomId || `ador-class-${assignment.tutorId}-${assignment.parentId}`;
  const maxDurationMinutes = assignment.maxDurationMinutes || 120;
  const totalSecondsTotal = maxDurationMinutes * 60;
  const resolvedRoleHint: 'admin' | 'tutor' = currentUser.role === 'admin' ? 'admin' : 'tutor';

  const [secondsElapsed, setSecondsElapsed] = useState<number>(0);
  const [callState, setCallState] = useState<'connecting' | 'connected' | 'reconnecting' | 'ended'>('connecting');
  const [audioEnabled, setAudioEnabled] = useState<boolean>(true);
  const [videoEnabled, setVideoEnabled] = useState<boolean>(true);
  const [audioOnlyMode, setAudioOnlyMode] = useState<boolean>(false);
  const [permissionDenied, setPermissionDenied] = useState<boolean>(false);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [isScreenSharing, setIsScreenSharing] = useState<boolean>(false);
  
  // Whiteboard state
  const [whiteboardOpen, setWhiteboardOpen] = useState<boolean>(false);
  const [penColor, setPenColor] = useState<string>('#004AAD');
  const [penWidth, setPenWidth] = useState<number>(4);
  const [isEraser, setIsEraser] = useState<boolean>(false);
  const [showGrid, setShowGrid] = useState<boolean>(false);
  const [studentCanDraw, setStudentCanDraw] = useState<boolean>(true);
  const [drawingHistory, setDrawingHistory] = useState<any[]>([]);

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const cameraTrackRef = useRef<MediaStreamTrack | null>(null);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dataChannelRef = useRef<RTCDataChannel | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef<boolean>(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);

  const sessionStartTimeRef = useRef<number>(Date.now());
  const hasLoggedSessionRef = useRef<boolean>(false);
  const warningGivenRef = useRef<boolean>(false);

  // Timer
  useEffect(() => {
    const timer = setInterval(() => {
      setSecondsElapsed((prev) => {
        const next = prev + 1;
        const remaining = totalSecondsTotal - next;
        if (remaining === 600 && !warningGivenRef.current) {
          warningGivenRef.current = true;
          showToast('info', '10 minutes remaining in this live tutoring session block.', 'Session Time Warning');
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [totalSecondsTotal, showToast]);

  const formatTime = (secs: number) => {
    const remaining = Math.max(0, totalSecondsTotal - secs);
    const h = Math.floor(remaining / 3600);
    const m = Math.floor((remaining % 3600) / 60);
    const s = remaining % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  // Acquire media stream with robust fallback to audio-only on camera error & graceful permission denied handling
  const acquireMedia = useCallback(async (useFacing: 'user' | 'environment', forceAudioOnly: boolean = false) => {
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(t => t.stop());
      localStreamRef.current = null;
    }

    let stream: MediaStream | null = null;
    let isAudioOnly = forceAudioOnly;

    if (!isAudioOnly) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
          video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: useFacing },
        });
        setPermissionDenied(false);
      } catch (err: any) {
        isAudioOnly = true;
        setAudioOnlyMode(true);
        if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
          setPermissionDenied(true);
        }
      }
    }

    if (isAudioOnly || !stream) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
          video: false,
        });
        setAudioOnlyMode(true);
        setVideoEnabled(false);
        setPermissionDenied(false);
      } catch (audioErr: any) {
        setAudioOnlyMode(true);
        setVideoEnabled(false);
        if (audioErr?.name === 'NotAllowedError' || audioErr?.name === 'SecurityError') {
          setPermissionDenied(true);
        }
        stream = new MediaStream();
      }
    }

    localStreamRef.current = stream;
    cameraTrackRef.current = stream.getVideoTracks()[0] || null;
    if (localVideoRef.current && stream) {
      localVideoRef.current.srcObject = stream;
    }
    return stream;
  }, []);

  // WebRTC initialization & Signaling with hardened media handling
  useEffect(() => {
    let isMounted = true;

    async function initMediaAndPeer() {
      try {
        const stream = await acquireMedia(facingMode, audioOnlyMode);
        if (!isMounted) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        const pc = new RTCPeerConnection({
          iceServers: [
            { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
            {
              urls: 'turn:openrelay.metered.ca:80',
              username: 'openrelayproject',
              credential: 'openrelayproject',
            },
          ],
        });
        pcRef.current = pc;

        stream.getTracks().forEach((track) => {
          pc.addTrack(track, stream);
        });

        // Data channel for whiteboard sync
        if (currentUser.role === 'tutor' || currentUser.role === 'admin') {
          const dc = pc.createDataChannel('ador-whiteboard', { ordered: true });
          setupDataChannel(dc);
          dataChannelRef.current = dc;
        } else {
          pc.ondatachannel = (event) => {
            setupDataChannel(event.channel);
            dataChannelRef.current = event.channel;
          };
        }

        pc.ontrack = (event) => {
          if (!remoteStreamRef.current) {
            remoteStreamRef.current = new MediaStream();
          }
          const incoming = event.streams[0] || new MediaStream();
          incoming.getTracks().forEach((track) => {
            if (!remoteStreamRef.current?.getTracks().some((t) => t.id === track.id)) {
              remoteStreamRef.current?.addTrack(track);
            }
          });
          if (remoteVideoRef.current) {
            remoteVideoRef.current.srcObject = remoteStreamRef.current;
          }
          setCallState('connected');
        };

        pc.onicecandidate = async (event) => {
          if (event.candidate) {
            await syncManager.signalWebRtcInterview({
              action: 'signal',
              roomId,
              tutorId: assignment.tutorId,
              roleHint: resolvedRoleHint,
              peerId: currentUser.id,
              signalType: 'candidate',
              signalPayload: event.candidate.toJSON(),
            });
          }
        };

        if (currentUser.role === 'tutor' || currentUser.role === 'admin') {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          await syncManager.signalWebRtcInterview({
            action: 'signal',
            roomId,
            tutorId: assignment.tutorId,
            roleHint: resolvedRoleHint,
            peerId: currentUser.id,
            signalType: 'offer',
            signalPayload: pc.localDescription,
          });
        }

        const pollInterval = setInterval(async () => {
          if (!isMounted || !pcRef.current) return;
          try {
            const resp = await syncManager.signalWebRtcInterview({
              action: 'poll',
              roomId,
              tutorId: assignment.tutorId,
              roleHint: resolvedRoleHint,
              peerId: currentUser.id,
            });
            if (resp && resp.signals && Array.isArray(resp.signals)) {
              for (const sig of resp.signals) {
                if (sig.fromPeerId === currentUser.id) continue;
                if (sig.type === 'offer' && pc.signalingState === 'stable') {
                  await pc.setRemoteDescription(new RTCSessionDescription(sig.payload));
                  const answer = await pc.createAnswer();
                  await pc.setLocalDescription(answer);
                  await syncManager.signalWebRtcInterview({
                    action: 'signal',
                    roomId,
                    tutorId: assignment.tutorId,
                    roleHint: resolvedRoleHint,
                    peerId: currentUser.id,
                    signalType: 'answer',
                    signalPayload: pc.localDescription,
                  });
                } else if (sig.type === 'answer' && pc.signalingState === 'have-local-offer') {
                  await pc.setRemoteDescription(new RTCSessionDescription(sig.payload));
                  setCallState('connected');
                } else if (sig.type === 'candidate' && sig.payload) {
                  try {
                    await pc.addIceCandidate(new RTCIceCandidate(sig.payload));
                  } catch {
                    // Ignore ICE candidate error
                  }
                }
              }
            }
          } catch {
            // Network poll error safe ignore
          }
        }, 2000);

        return () => {
          clearInterval(pollInterval);
        };
      } catch (err) {
        console.error('Media acquisition error:', err);
      }
    }

    initMediaAndPeer();

    return () => {
      isMounted = false;
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      if (pcRef.current) {
        pcRef.current.close();
      }
    };
  }, [roomId, assignment.tutorId, currentUser, resolvedRoleHint, acquireMedia, facingMode, audioOnlyMode]);

  // Switch camera facing mode (user <-> environment)
  const handleSwitchCamera = async () => {
    const nextFacing = facingMode === 'user' ? 'environment' : 'user';
    setFacingMode(nextFacing);
    try {
      const newStream = await acquireMedia(nextFacing, false);
      setAudioOnlyMode(false);
      setVideoEnabled(true);
      if (pcRef.current && newStream) {
        const videoTrack = newStream.getVideoTracks()[0];
        const sender = pcRef.current.getSenders().find((s) => s.track && s.track.kind === 'video');
        if (sender && videoTrack) {
          await sender.replaceTrack(videoTrack);
        }
      }
      showToast('success', `Switched to ${nextFacing === 'user' ? 'Front' : 'Back'} camera.`, 'Camera Switched');
    } catch {
      showToast('error', 'Failed to switch camera.', 'Switch Error');
    }
  };

  const setupDataChannel = (dc: RTCDataChannel) => {
    dc.onopen = () => console.log('Whiteboard data channel open');
    dc.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'draw') {
          drawLineOnCanvas(msg.x0, msg.y0, msg.x1, msg.y1, msg.color, msg.width, msg.isEraser, false);
        } else if (msg.type === 'clear') {
          clearCanvasLocal(false);
        } else if (msg.type === 'whiteboard-toggle') {
          setWhiteboardOpen(msg.open);
        } else if (msg.type === 'lock-toggle') {
          setStudentCanDraw(msg.canDraw);
        }
      } catch {
        // Parse error
      }
    };
  };

  const broadcastDataMessage = (msg: any) => {
    if (dataChannelRef.current && dataChannelRef.current.readyState === 'open') {
      dataChannelRef.current.send(JSON.stringify(msg));
    }
  };

  const toggleWhiteboard = () => {
    const nextState = !whiteboardOpen;
    setWhiteboardOpen(nextState);
    broadcastDataMessage({ type: 'whiteboard-toggle', open: nextState });
  };

  const toggleScreenShare = async () => {
    if (typeof navigator.mediaDevices?.getDisplayMedia !== 'function') {
      showToast('error', 'Screen sharing requires a desktop or laptop browser.', 'Not Supported on Mobile');
      return;
    }
    if (!isScreenSharing) {
      try {
        const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
        const screenTrack = screenStream.getVideoTracks()[0];
        screenStreamRef.current = screenStream;

        screenTrack.onended = () => {
          stopScreenShare();
        };

        if (pcRef.current) {
          const sender = pcRef.current.getSenders().find((s) => s.track && s.track.kind === 'video');
          if (sender) {
            await sender.replaceTrack(screenTrack);
          }
        }
        setIsScreenSharing(true);
      } catch {
        showToast('info', 'Screen share cancelled or blocked.', 'Screen Share');
      }
    } else {
      stopScreenShare();
    }
  };

  const stopScreenShare = async () => {
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    if (pcRef.current && cameraTrackRef.current) {
      const sender = pcRef.current.getSenders().find((s) => s.track && s.track.kind === 'video');
      if (sender) {
        await sender.replaceTrack(cameraTrackRef.current);
      }
    }
    setIsScreenSharing(false);
  };

  const handleEndClass = () => {
    if (!hasLoggedSessionRef.current) {
      hasLoggedSessionRef.current = true;
      const endedAt = Date.now();
      const durationMinutes = Math.max(1, Math.round((endedAt - sessionStartTimeRef.current) / 60000));
      const sessionRecord: OnlineTutoringSessionRecord = {
        id: `session-${Date.now()}`,
        assignmentId: assignment.id,
        roomId: assignment.roomId,
        tutorId: assignment.tutorId,
        tutorName: assignment.tutorName,
        parentId: assignment.parentId,
        parentName: assignment.parentName,
        studentName: assignment.studentName,
        startedAt: sessionStartTimeRef.current,
        endedAt,
        durationMinutes,
        mode: 'p2p',
        whiteboardUsed: drawingHistory.length > 0,
        screenShareUsed: isScreenSharing,
      };
      if (onSaveSessionRecord) {
        onSaveSessionRecord(sessionRecord);
      }
      showToast('success', `Live class ended successfully (${durationMinutes} mins logged).`, 'Session Completed');
    }
    onClose();
  };

  const startDrawing = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    if (currentUser.role === 'parent' && !studentCanDraw) {
      showToast('info', 'Student drawing is currently locked by the tutor.', 'Permission Locked');
      return;
    }
    isDrawingRef.current = true;
    const pt = getCanvasPoint(e);
    lastPointRef.current = pt;
  };

  const drawOnCanvas = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !lastPointRef.current) return;
    if (currentUser.role === 'parent' && !studentCanDraw) return;
    const currentPt = getCanvasPoint(e);
    const canvas = canvasRef.current;
    if (!canvas) return;

    const x0 = lastPointRef.current.x / canvas.width;
    const y0 = lastPointRef.current.y / canvas.height;
    const x1 = currentPt.x / canvas.width;
    const y1 = currentPt.y / canvas.height;

    drawLineOnCanvas(x0, y0, x1, y1, penColor, penWidth, isEraser, true);
    lastPointRef.current = currentPt;
  };

  const stopDrawing = () => {
    isDrawingRef.current = false;
    lastPointRef.current = null;
  };

  const getCanvasPoint = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const clientX = 'touches' in e ? e.touches[0].clientX : (e as React.MouseEvent).clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : (e as React.MouseEvent).clientY;
    return {
      x: (clientX - rect.left) * (canvas.width / rect.width),
      y: (clientY - rect.top) * (canvas.height / rect.height),
    };
  };

  const drawLineOnCanvas = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    color: string,
    width: number,
    eraser: boolean,
    broadcast: boolean
  ) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.strokeStyle = eraser ? '#FFFFFF' : color;
    ctx.lineWidth = eraser ? width * 3 : width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.beginPath();
    ctx.moveTo(x0 * canvas.width, y0 * canvas.height);
    ctx.lineTo(x1 * canvas.width, y1 * canvas.height);
    ctx.stroke();

    if (broadcast) {
      setDrawingHistory((prev) => [...prev, { x0, y0, x1, y1, color, width, isEraser: eraser }]);
      broadcastDataMessage({ type: 'draw', x0, y0, x1, y1, color, width, isEraser: eraser });
    }
  };

  const clearCanvasLocal = (broadcast: boolean) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setDrawingHistory([]);
    if (broadcast) {
      broadcastDataMessage({ type: 'clear' });
    }
  };

  const saveCanvasAsPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const link = document.createElement('a');
    link.download = `ador-whiteboard-${assignment.studentName || 'class'}-${Date.now()}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      title="allow='camera; microphone; display-capture'"
      className="fixed inset-0 z-[100050] bg-[#004AAD] backdrop-blur-md flex flex-col items-center justify-between p-2 sm:p-4 overflow-hidden"
    >
      {/* Header Bar */}
      <div className="w-full max-w-7xl bg-white rounded-2xl shadow-2xl border-2 border-[#004AAD] px-4 py-3 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#004AAD] text-white flex items-center justify-center font-black">
            <Radio className="w-5 h-5 animate-pulse" />
          </div>
          <div>
            <h2 className="text-sm sm:text-base font-black text-[#004AAD] flex items-center gap-2">
              <span>Online Tutoring Live Desk {audioOnlyMode && '(Audio-Only Mode)'}</span>
              <span className="text-xs px-2 py-0.5 rounded-full bg-[#004AAD] text-white border border-[#004AAD]">
                {assignment.studentName} ({assignment.parentName})
              </span>
            </h2>
            <p className="text-xs text-[#004AAD] font-medium opacity-90">
              Tutor: <strong className="text-[#004AAD]">{assignment.tutorName}</strong> &bull; Room: {roomId}
            </p>
          </div>
        </div>

        {/* Countdown Timer & End Class */}
        <div className="flex items-center gap-3">
          <div className="hidden sm:flex items-center gap-1.5 px-3 py-1 rounded-xl bg-[#004AAD] text-white text-xs font-black border border-[#004AAD]">
            <Clock className="w-4 h-4 shrink-0" />
            <span>{formatTime(secondsElapsed)}</span>
          </div>

          <button
            type="button"
            onClick={handleSwitchCamera}
            className="p-2.5 rounded-xl bg-white hover:bg-[#004AAD] hover:text-white text-[#004AAD] text-xs font-black border-2 border-[#004AAD] shadow-md transition-all cursor-pointer inline-flex items-center gap-1"
            title="Switch Front/Back Camera"
          >
            <RefreshCw className="w-4 h-4" />
            <span className="hidden sm:inline">Switch Cam</span>
          </button>

          <button
            type="button"
            onClick={handleEndClass}
            className="px-4 py-2 rounded-xl bg-white hover:bg-[#004AAD] hover:text-white text-[#004AAD] text-xs font-black border-2 border-[#004AAD] shadow-md transition-all cursor-pointer inline-flex items-center gap-1.5"
          >
            <PhoneOff className="w-4 h-4 shrink-0" />
            <span>End Class</span>
          </button>
        </div>
      </div>

      {/* Permission Denied Notice Banner */}
      {permissionDenied && (
        <div className="w-full max-w-7xl bg-white text-[#004AAD] rounded-2xl p-3 border-2 border-[#004AAD] text-xs font-bold flex items-center justify-between gap-3 shrink-0 shadow-lg animate-fade-in">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-[#004AAD] shrink-0" />
            <span>Camera & microphone access was blocked or denied by browser. The room is operating in virtual whiteboard & messaging mode. To enable camera/mic, click the lock/camera icon in your browser address bar and refresh.</span>
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-3 py-1.5 rounded-xl bg-[#004AAD] text-white text-xs font-black cursor-pointer shrink-0 hover:opacity-90"
          >
            Reload Page
          </button>
        </div>
      )}

      {/* Main Stage (Video + Whiteboard) */}
      <div className="w-full max-w-7xl flex-1 my-3 grid grid-cols-1 lg:grid-cols-12 gap-3 min-h-0">
        <div className={`col-span-1 ${whiteboardOpen ? 'lg:col-span-6' : 'lg:col-span-12'} grid grid-cols-1 sm:grid-cols-2 gap-3 h-full min-h-0`}>
          <div className="relative bg-[#004AAD] rounded-3xl border-2 border-white overflow-hidden shadow-2xl flex items-center justify-center">
            <video
              ref={remoteVideoRef}
              autoPlay
              playsInline
              className={`w-full h-full ${isScreenSharing ? 'object-contain' : 'object-cover'}`}
            />
            <div className="absolute bottom-3 left-3 bg-[#004AAD] text-white border border-white px-3 py-1 rounded-lg text-xs font-bold flex items-center gap-2 shadow-md">
              <span className="w-2 h-2 rounded-full bg-white animate-pulse"></span>
              <span>{currentUser.role === 'tutor' ? assignment.parentName : assignment.tutorName} (Remote)</span>
            </div>
          </div>

          <div className="relative bg-[#004AAD] rounded-3xl border-2 border-white overflow-hidden shadow-2xl flex items-center justify-center">
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className="w-full h-full object-cover transform -scale-x-100"
            />
            {audioOnlyMode && (
              <div className="absolute inset-0 bg-[#004AAD] flex flex-col items-center justify-center text-white p-4 text-center">
                <Camera className="w-12 h-12 mb-2 opacity-80" />
                <p className="text-sm font-black">Audio-Only / Virtual Room Active</p>
                <p className="text-xs opacity-80 mt-1">Camera disabled or unavailable. Whiteboard and chat are fully active.</p>
              </div>
            )}
            <div className="absolute bottom-3 left-3 bg-[#004AAD] text-white border border-white px-3 py-1 rounded-lg text-xs font-bold flex items-center gap-2 shadow-md">
              <span>{currentUser.name} (You)</span>
              {isScreenSharing && <span className="text-white font-black">(Sharing Screen)</span>}
            </div>
          </div>
        </div>

        {whiteboardOpen && (
          <div className="col-span-1 lg:col-span-6 bg-white rounded-3xl border-2 border-[#004AAD] shadow-2xl flex flex-col overflow-hidden h-full min-h-0">
            <div className="bg-white border-b border-[#004AAD] px-3 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2">
                <Edit3 className="w-4 h-4 text-[#004AAD]" />
                <span className="text-xs font-black text-[#004AAD]">Interactive Whiteboard</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {['#004AAD', '#FFFFFF', '#111827', '#334155'].map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => { setPenColor(c); setIsEraser(false); }}
                    className={`w-6 h-6 rounded-full border-2 ${penColor === c && !isEraser ? 'border-[#004AAD] scale-110 shadow-sm' : 'border-[#004AAD]'}`}
                    style={{ backgroundColor: c }}
                    aria-label={`Pen color ${c}`}
                  />
                ))}
                <button
                  type="button"
                  onClick={() => setIsEraser(!isEraser)}
                  className={`p-1.5 rounded-lg border-2 ${isEraser ? 'bg-[#004AAD] text-white border-[#004AAD]' : 'bg-white text-[#004AAD] border-[#004AAD]'}`}
                  title="Eraser"
                >
                  <Eraser className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowGrid(!showGrid)}
                  className={`p-1.5 rounded-lg border-2 ${showGrid ? 'bg-[#004AAD] text-white border-[#004AAD]' : 'bg-white text-[#004AAD] border-[#004AAD]'}`}
                  title="Toggle Math Grid"
                >
                  <Grid className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => clearCanvasLocal(true)}
                  className="p-1.5 rounded-lg bg-white text-[#004AAD] border-2 border-[#004AAD] hover:bg-[#004AAD] hover:text-white transition-all"
                  title="Clear Board"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={saveCanvasAsPng}
                  className="p-1.5 rounded-lg bg-[#004AAD] text-white border-2 border-[#004AAD]"
                  title="Save PNG"
                >
                  <Download className="w-3.5 h-3.5" />
                </button>
                {currentUser.role === 'tutor' && (
                  <button
                    type="button"
                    onClick={() => {
                      const next = !studentCanDraw;
                      setStudentCanDraw(next);
                      broadcastDataMessage({ type: 'lock-toggle', canDraw: next });
                      showToast('info', next ? 'Student can now draw on whiteboard.' : 'Student whiteboard drawing locked.', 'Permission Updated');
                    }}
                    className="px-2.5 py-1 rounded-lg border-2 bg-[#004AAD] text-white border-[#004AAD] text-xs font-bold flex items-center gap-1"
                    title="Toggle Student Drawing Permission"
                  >
                    {studentCanDraw ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                    <span>{studentCanDraw ? 'Unlocked' : 'Locked'}</span>
                  </button>
                )}
              </div>
            </div>

            <div className={`flex-1 relative bg-white overflow-hidden cursor-crosshair ${showGrid ? 'bg-[linear-gradient(to_right,#004AAD_1px,transparent_1px),linear-gradient(to_bottom,#004AAD_1px,transparent_1px)] bg-[size:24px_24px]' : ''}`}>
              <canvas
                ref={canvasRef}
                width={1000}
                height={700}
                className="w-full h-full touch-none"
                onMouseDown={startDrawing}
                onMouseMove={drawOnCanvas}
                onMouseUp={stopDrawing}
                onMouseLeave={stopDrawing}
                onTouchStart={startDrawing}
                onTouchMove={drawOnCanvas}
                onTouchEnd={stopDrawing}
              />
            </div>
          </div>
        )}
      </div>

      {/* Control Footer Bar */}
      <div className="w-full max-w-7xl bg-white rounded-2xl shadow-2xl border-2 border-[#004AAD] px-4 py-3 flex flex-wrap items-center justify-center gap-3 shrink-0">
        <button
          type="button"
          onClick={() => {
            if (!localStreamRef.current) return;
            const t = localStreamRef.current.getAudioTracks()[0];
            if (t) {
              t.enabled = !audioEnabled;
              setAudioEnabled(!audioEnabled);
            }
          }}
          className={`px-4 py-2.5 rounded-xl border-2 text-xs font-black inline-flex items-center gap-2 cursor-pointer ${audioEnabled ? 'bg-white text-[#004AAD] border-[#004AAD]' : 'bg-[#004AAD] text-white border-[#004AAD]'}`}
        >
          {audioEnabled ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
          <span>{audioEnabled ? 'Mute Mic' : 'Unmute'}</span>
        </button>

        <button
          type="button"
          onClick={async () => {
            if (videoEnabled) {
              if (localStreamRef.current) {
                localStreamRef.current.getVideoTracks().forEach(t => t.stop());
              }
              setVideoEnabled(false);
              showToast('info', 'Camera turned off.', 'Camera Off');
            } else {
              try {
                const newStream = await acquireMedia(facingMode, false);
                setAudioOnlyMode(false);
                setVideoEnabled(true);
                if (pcRef.current && newStream) {
                  const videoTrack = newStream.getVideoTracks()[0];
                  const sender = pcRef.current.getSenders().find((s) => s.track && s.track.kind === 'video');
                  if (sender && videoTrack) {
                    await sender.replaceTrack(videoTrack);
                  }
                }
                showToast('success', 'Camera turned on.', 'Camera On');
              } catch {
                showToast('error', 'Could not turn camera on. Permission or device busy.', 'Camera Error');
              }
            }
          }}
          className={`px-4 py-2.5 rounded-xl border-2 text-xs font-black inline-flex items-center gap-2 cursor-pointer ${videoEnabled ? 'bg-white text-[#004AAD] border-[#004AAD]' : 'bg-[#004AAD] text-white border-[#004AAD]'}`}
        >
          {videoEnabled ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
          <span>{videoEnabled ? 'Camera Off' : 'Camera On'}</span>
        </button>

        <button
          type="button"
          onClick={toggleScreenShare}
          className={`px-4 py-2.5 rounded-xl border-2 text-xs font-black inline-flex items-center gap-2 cursor-pointer ${isScreenSharing ? 'bg-[#004AAD] text-white border-[#004AAD]' : 'bg-white text-[#004AAD] border-[#004AAD]'}`}
        >
          <MonitorUp className="w-4 h-4" />
          <span>{isScreenSharing ? 'Stop Sharing' : 'Share Screen'}</span>
        </button>

        <button
          type="button"
          onClick={toggleWhiteboard}
          className={`px-4 py-2.5 rounded-xl border-2 text-xs font-black inline-flex items-center gap-2 cursor-pointer ${whiteboardOpen ? 'bg-[#004AAD] text-white border-[#004AAD]' : 'bg-white text-[#004AAD] border-[#004AAD]'}`}
        >
          <Edit3 className="w-4 h-4" />
          <span>{whiteboardOpen ? 'Close Whiteboard' : 'Whiteboard'}</span>
        </button>
      </div>
    </div>,
    document.body
  );
};
