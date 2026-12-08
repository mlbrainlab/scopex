import mongoose from 'mongoose';

// Report submissions. formData keys are the template field keys and are
// permanent: renaming one would split old records from new ones.
// Attachments are referenced as formData.attachmentId; older records may
// carry formData.filePath, which pointed at storage that no longer exists.
const FormSubmissionSchema = new mongoose.Schema({
    templateName: { type: String, required: true },
    formData: { type: Object, required: true },
    date: { type: Date, default: Date.now },
    createdBy: { type: String },
});

export default mongoose.models.FormSubmission ?? mongoose.model('FormSubmission', FormSubmissionSchema);
