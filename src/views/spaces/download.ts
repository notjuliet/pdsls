import { addNotification } from "../../components/ui/notification.jsx";

/** Saves a file through a temporary link, as the browser's own download. */
const saveFile = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

/** A STAR archive's file name: what it holds, then when it was taken. */
export const starFileName = (...parts: string[]) =>
  `${[...parts, new Date().toISOString()].join("-").replace(/[:/]/g, "_")}.star`;

/** Fetches a file and saves it, reporting a failure as a notification. */
export const downloadFile = async (fetchFile: () => Promise<Blob>, name: string) => {
  try {
    saveFile(await fetchFile(), name);
  } catch (err) {
    addNotification({
      message: err instanceof Error ? err.message : "Could not download the file",
      type: "error",
      duration: 5000,
    });
  }
};
