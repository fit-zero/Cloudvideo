import type { User } from 'firebase/auth';
import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
  deleteDoc,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  BLUEPRINT_CONSTRAINTS,
  QUALITY_TIERS,
  normalizeAllowedEmails,
} from './vaultValidation';
import type { RemoteUserProfile, SharePolicyRecord, VideoRecord } from '../types/vault';

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, BLUEPRINT_CONSTRAINTS.ID_MAX_LENGTH);
  return cleaned || 'id_default';
}

export async function loadOrCreateUserProfile(user: User): Promise<RemoteUserProfile | null> {
  if (!user.emailVerified) return null;
  const uid = sanitizeId(user.uid);
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      return {
        uid,
        displayName: String(data.displayName || user.displayName || 'Creator'),
        email: String(data.email || user.email || ''),
        photoUrl: String(data.photoUrl || user.photoURL || ''),
        defaultAbrMode: (data.defaultAbrMode as RemoteUserProfile['defaultAbrMode']) || 'auto',
        defaultVisibility: (data.defaultVisibility as RemoteUserProfile['defaultVisibility']) || 'private',
        autoTranscode: Boolean(data.autoTranscode ?? true),
      };
    }

    const profile: RemoteUserProfile = {
      uid,
      displayName: (user.displayName || 'Creator').slice(0, 100),
      email: (user.email || '').slice(0, 200),
      photoUrl: (user.photoURL || '').slice(0, 500),
      defaultAbrMode: 'auto',
      defaultVisibility: 'private',
      autoTranscode: true,
    };

    await setDoc(ref, {
      ...profile,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return profile;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveUserProfilePreferences(
  user: User,
  prefs: Pick<RemoteUserProfile, 'displayName' | 'defaultAbrMode' | 'defaultVisibility' | 'autoTranscode'>,
): Promise<void> {
  if (!user.emailVerified) return;
  const uid = sanitizeId(user.uid);
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      displayName: prefs.displayName.trim().slice(0, 100) || 'Creator',
      photoUrl: (user.photoURL || '').slice(0, 500),
      defaultAbrMode: prefs.defaultAbrMode,
      defaultVisibility: prefs.defaultVisibility,
      autoTranscode: Boolean(prefs.autoTranscode),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function syncVideoAndRenditionsToFirestore(user: User, video: VideoRecord): Promise<void> {
  if (!user.emailVerified || video.ownerId !== user.uid) return;
  const videoId = sanitizeId(video.videoId);
  const videoRef = doc(db, 'videos', videoId);

  try {
    const existingSnap = await getDoc(videoRef);
    const basePayload = {
      videoId,
      ownerId: sanitizeId(user.uid),
      title: video.title.slice(0, BLUEPRINT_CONSTRAINTS.TITLE_MAX_LENGTH),
      originalFileName: video.originalFileName.slice(0, BLUEPRINT_CONSTRAINTS.FILENAME_MAX_LENGTH),
      mimeType: BLUEPRINT_CONSTRAINTS.MIME_PATTERN.test(video.mimeType) ? video.mimeType : 'video/mp4',
      extension: BLUEPRINT_CONSTRAINTS.EXT_PATTERN.test(video.extension) ? video.extension : '.mp4',
      originalSizeBytes: Math.max(1, video.originalSizeBytes),
      durationSec: Math.max(0, video.durationSec),
      width: Math.max(0, video.width),
      height: Math.max(0, video.height),
      transcodeStatus: video.transcodeStatus,
      overallProgress: Math.min(100, Math.max(0, video.overallProgress)),
      visibility: video.visibility,
      shareId: sanitizeId(video.shareId),
    };

    if (!existingSnap.exists()) {
      await setDoc(videoRef, {
        ...basePayload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (existingSnap.data().transcodeStatus !== 'completed') {
      await updateDoc(videoRef, {
        transcodeStatus: basePayload.transcodeStatus,
        overallProgress: basePayload.overallProgress,
        durationSec: basePayload.durationSec,
        width: basePayload.width,
        height: basePayload.height,
        updatedAt: serverTimestamp(),
      });
    }

    for (const tier of QUALITY_TIERS) {
      const r = video.renditions[tier];
      const rRef = doc(db, 'videos', videoId, 'renditions', tier);
      const rSnap = await getDoc(rRef);
      const renditionPayload = {
        tier,
        videoId,
        ownerId: sanitizeId(user.uid),
        status: r.status,
        progress: Math.min(100, Math.max(0, r.progress)),
        bitrateKbps: Math.max(0, r.bitrateKbps),
        fileSizeBytes: Math.max(0, r.fileSizeBytes),
        width: Math.max(0, r.width),
        height: Math.max(0, r.height),
        updatedAt: serverTimestamp(),
      };

      if (!rSnap.exists()) {
        await setDoc(rRef, renditionPayload);
      } else if (rSnap.data().status !== 'completed') {
        await updateDoc(rRef, {
          status: renditionPayload.status,
          progress: renditionPayload.progress,
          bitrateKbps: renditionPayload.bitrateKbps,
          fileSizeBytes: renditionPayload.fileSizeBytes,
          width: renditionPayload.width,
          height: renditionPayload.height,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `videos/${videoId}`);
  }
}

export async function syncSharePolicyToFirestore(user: User, share: SharePolicyRecord): Promise<void> {
  if (!user.emailVerified || share.ownerId !== user.uid) return;
  const shareId = sanitizeId(share.shareId);
  const videoId = sanitizeId(share.videoId);
  const ref = doc(db, 'shares', shareId);

  try {
    const snap = await getDoc(ref);
    const allowedEmails =
      share.visibility === 'restricted' ? normalizeAllowedEmails(share.allowedEmails) : [];

    if (!snap.exists()) {
      await setDoc(ref, {
        shareId,
        videoId,
        ownerId: sanitizeId(user.uid),
        visibility: share.visibility,
        hasPassword: Boolean(share.hasPassword),
        expiresAtMs: Math.max(0, share.expiresAtMs),
        allowedEmails,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        visibility: share.visibility,
        hasPassword: Boolean(share.hasPassword),
        expiresAtMs: Math.max(0, share.expiresAtMs),
        allowedEmails,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `shares/${shareId}`);
  }
}

export async function deleteVideoInFirestore(user: User, videoId: string, shareId: string): Promise<void> {
  if (!user.emailVerified) return;
  const cleanVid = sanitizeId(videoId);
  const cleanShare = sanitizeId(shareId);
  try {
    for (const tier of QUALITY_TIERS) {
      await deleteDoc(doc(db, 'videos', cleanVid, 'renditions', tier));
    }
    await deleteDoc(doc(db, 'shares', cleanShare));
    await deleteDoc(doc(db, 'videos', cleanVid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `videos/${cleanVid}`);
  }
}
