import { ledgerContext } from "@/lib/context";
import { saveFileRecord } from "@/lib/files";
import { LedgerError } from "@/lib/ledger/errors";

export async function POST(request: Request) {
    const { db, companyId, user } = await ledgerContext();
    const body = await request.json();

    try {
        const saved = await saveFileRecord(db, companyId, user.id, {
            fileName: body.fileName,
            fileSize: body.fileSize,
            mimeType: body.mimeType,
        });
        return Response.json(saved, { status: 201 }); //Succesfully Created
    } catch (err) {
        if (err instanceof LedgerError) {
            return Response.json({ error: err.message }, { status: 400});
        }
        throw err;
    }
}