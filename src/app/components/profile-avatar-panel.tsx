"use client";

import { useRef, useState, useTransition } from "react";
import {
  loadOwnAvatarAction,
  removeAvatarAction,
  updateAvatarShapeAction,
  uploadAvatarAction,
} from "@/app/actions/avatar";
import {
  AvatarCropper,
  type AvatarShape,
} from "@/app/components/avatar-cropper";
import { UserAvatar } from "@/app/components/user-avatar";

export function ProfileAvatarPanel({
  userId,
  label,
  shape,
  status,
}: {
  userId: string;
  label: string;
  shape: string;
  status: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [cropFile, setCropFile] = useState<File | null>(null);
  const [localShape, setLocalShape] = useState<AvatarShape>(
    shape === "rounded" ? "rounded" : "circle",
  );
  const [localStatus, setLocalStatus] = useState(status);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const hasPhoto = localStatus !== "none";

  function onPick(file: File | undefined) {
    setError(null);
    setMessage(null);
    if (!file) return;
    if (file.type !== "image/png") {
      setError("Please choose a PNG file.");
      return;
    }
    setCropFile(file);
  }

  function onConfirm(blob: Blob, nextShape: AvatarShape) {
    setCropFile(null);
    const form = new FormData();
    form.set("shape", nextShape);
    form.set("avatar", new File([blob], "avatar.png", { type: "image/png" }));
    startTransition(async () => {
      const result = await uploadAvatarAction(null, form);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setLocalShape(nextShape);
      setLocalStatus(result.status);
      setMessage(result.message);
    });
  }

  function onEdit() {
    setError(null);
    setMessage(null);
    startTransition(async () => {
      const result = await loadOwnAvatarAction();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const response = await fetch(result.dataUrl);
      const blob = await response.blob();
      setCropFile(new File([blob], "avatar.png", { type: "image/png" }));
    });
  }

  function onRemove() {
    setError(null);
    setMessage(null);
    startTransition(async () => {
      const result = await removeAvatarAction();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setLocalStatus("none");
      setMessage(result.message);
    });
  }

  function onShape(next: AvatarShape) {
    if (next === localShape) return;
    setError(null);
    setMessage(null);
    const previous = localShape;
    setLocalShape(next);
    startTransition(async () => {
      const result = await updateAvatarShapeAction(next);
      if (!result.ok) {
        setLocalShape(previous);
        setError(result.error);
        return;
      }
      setMessage(result.message);
    });
  }

  const statusLabel =
    localStatus === "approved"
      ? "Live"
      : localStatus === "pending"
        ? "Pending review"
        : localStatus === "rejected"
          ? "Rejected — try another"
          : "No photo yet";

  return (
    <div className="space-y-3">
      <h3 className="font-semibold text-[#0A3D45]">Profile picture</h3>

      <div className="flex items-center gap-4">
        <UserAvatar
          userId={userId}
          label={label}
          shape={localShape}
          status={localStatus === "rejected" ? "none" : localStatus}
          size={72}
        />
        <div className="min-w-0 text-sm text-[#0A3D45]/75">
          <p>
            Status: <strong>{statusLabel}</strong>
          </p>
          <p className="text-xs text-[#0A3D45]/55">
            Shape: {localShape === "rounded" ? "Rounded box" : "Circle"}
          </p>
        </div>
      </div>

      {hasPhoto ? (
        <div className="flex gap-2">
          <button
            type="button"
            className={`tide-btn-secondary flex-1 text-sm ${
              localShape === "circle" ? "ring-2 ring-[#0A3D45]/40" : ""
            }`}
            disabled={pending}
            onClick={() => onShape("circle")}
          >
            Circle
          </button>
          <button
            type="button"
            className={`tide-btn-secondary flex-1 text-sm ${
              localShape === "rounded" ? "ring-2 ring-[#0A3D45]/40" : ""
            }`}
            disabled={pending}
            onClick={() => onShape("rounded")}
          >
            Rounded box
          </button>
        </div>
      ) : null}

      <input
        ref={inputRef}
        type="file"
        accept="image/png"
        className="hidden"
        onChange={(e) => {
          onPick(e.target.files?.[0]);
          e.target.value = "";
        }}
      />

      <div className="flex flex-wrap gap-2">
        {hasPhoto ? (
          <button
            type="button"
            className="tide-btn-secondary text-sm disabled:opacity-60"
            disabled={pending}
            onClick={onEdit}
          >
            {pending ? "Working…" : "Edit"}
          </button>
        ) : null}
        <button
          type="button"
          className="tide-btn-secondary text-sm disabled:opacity-60"
          disabled={pending}
          onClick={() => inputRef.current?.click()}
        >
          {pending ? "Working…" : "Change"}
        </button>
        {hasPhoto ? (
          <button
            type="button"
            className="tide-btn-secondary text-sm disabled:opacity-60"
            disabled={pending}
            onClick={onRemove}
          >
            Remove
          </button>
        ) : null}
      </div>

      {error ? <p className="text-sm text-[#9b2f22]">{error}</p> : null}
      {message ? <p className="text-sm text-[#0A3D45]/75">{message}</p> : null}

      {cropFile ? (
        <AvatarCropper
          file={cropFile}
          initialShape={localShape}
          onCancel={() => setCropFile(null)}
          onConfirm={onConfirm}
        />
      ) : null}
    </div>
  );
}
