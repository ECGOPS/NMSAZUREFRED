const express = require('express');
const { BlobServiceClient } = require('@azure/storage-blob');
const multer = require('multer');
const router = express.Router();

// Configure multer for memory storage with increased file size limit
const upload = multer({ 
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024 // 50MB limit
  }
});

// Initialize Azure Blob Service Client
const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING;
let blobServiceClient;

if (connectionString) {
  try {
    blobServiceClient = BlobServiceClient.fromConnectionString(connectionString);
  } catch (error) {
    console.error('Failed to initialize Azure Storage client:', error);
  }
}

const containerName = 'uploads';

/**
 * Upload photo from base64 data
 * POST /api/photoUpload/base64
 */
router.post('/base64', async (req, res) => {
  try {
    const { base64Data, assetId, photoType = 'photo' } = req.body;

    if (!blobServiceClient) {
      return res.status(500).json({ 
        success: false, 
        error: 'Azure Storage not configured' 
      });
    }

    if (!base64Data || !assetId) {
      return res.status(400).json({ 
        success: false, 
        error: 'Missing required fields: base64Data, assetId' 
      });
    }

    // Remove data URL prefix if present
    const base64String = base64Data.replace(/^data:image\/[a-z]+;base64,/, '');
    
    // Convert base64 to buffer
    const buffer = Buffer.from(base64String, 'base64');
    
    // Generate blob name based on photo type
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    let blobName;
    
    console.log(`[PhotoUpload] Processing upload:`, { assetId, photoType, timestamp });
    
    if (photoType === 'overhead-inspection') {
      blobName = `overhead-inspections/${assetId}/${photoType}-${timestamp}.jpg`;
      console.log(`[PhotoUpload] Using overhead-inspections path:`, blobName);
    } else if (photoType === 'vit-asset') {
      blobName = `vit-assets/${assetId}/${photoType}-${timestamp}.jpg`;
      console.log(`[PhotoUpload] Using vit-assets path:`, blobName);
    } else {
      // Default to vit-assets for backward compatibility
      blobName = `vit-assets/${assetId}/${photoType}-${timestamp}.jpg`;
      console.log(`[PhotoUpload] Using default vit-assets path:`, blobName);
    }
    
    // Get blob client
    const containerClient = blobServiceClient.getContainerClient(containerName);
    const blockBlobClient = containerClient.getBlockBlobClient(blobName);
    
    // Upload to blob storage
    await blockBlobClient.upload(buffer, buffer.length, {
      blobHTTPHeaders: {
        blobContentType: 'image/jpeg',
        blobCacheControl: 'public, max-age=31536000' // Cache for 1 year
      }
    });
    
    // Generate public URL
    const publicUrl = `https://${blobServiceClient.accountName}.blob.core.windows.net/${containerName}/${blobName}`;
    
    res.json({
      success: true,
      url: publicUrl
    });
    
  } catch (error) {
    console.error('Error uploading photo to blob storage:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to upload photo'
    });
  }
});

/**
 * Upload photo from file
 * POST /api/photoUpload/file
 */
router.post('/file', upload.single('photo'), async (req, res) => {
  try {
    const { assetId, photoType = 'photo' } = req.body;
    const file = req.file;

    if (!blobServiceClient) {
      return res.status(500).json({ 
        success: false, 
        error: 'Azure Storage not configured' 
      });
    }

    if (!file || !assetId) {
      return res.status(400).json({ 
        success: false, 
        error: 'Missing required fields: photo file, assetId' 
      });
    }

    // Generate blob name based on photo type
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const extension = file.originalname.split('.').pop() || 'jpg';
    let blobName;
    
    if (photoType === 'overhead-inspection') {
      blobName = `overhead-inspections/${assetId}/${photoType}-${timestamp}.${extension}`;
    } else if (photoType === 'vit-asset') {
      blobName = `vit-assets/${assetId}/${photoType}-${timestamp}.${extension}`;
    } else {
      // Default to vit-assets for backward compatibility
      blobName = `vit-assets/${assetId}/${photoType}-${timestamp}.${extension}`;
    }
    
    // Get blob client
    const containerClient = blobServiceClient.getContainerClient(containerName);
    const blockBlobClient = containerClient.getBlockBlobClient(blobName);
    
    // Upload to blob storage
    await blockBlobClient.upload(file.buffer, file.buffer.length, {
      blobHTTPHeaders: {
        blobContentType: file.mimetype || 'image/jpeg',
        blobCacheControl: 'public, max-age=31536000' // Cache for 1 year
      }
    });
    
    // Generate public URL
    const publicUrl = `https://${blobServiceClient.accountName}.blob.core.windows.net/${containerName}/${blobName}`;
    
    res.json({
      success: true,
      url: publicUrl
    });
    
  } catch (error) {
    console.error('Error uploading file to blob storage:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to upload file'
    });
  }
});

/**
 * Delete photo from blob storage
 * DELETE /api/photoUpload/delete
 */
router.delete('/delete', async (req, res) => {
  try {
    const { photoUrl } = req.body;

    if (!blobServiceClient) {
      return res.status(500).json({ 
        success: false, 
        error: 'Azure Storage not configured' 
      });
    }

    if (!photoUrl) {
      return res.status(400).json({ 
        success: false, 
        error: 'Missing photoUrl' 
      });
    }

    // Extract blob name from URL
    const url = new URL(photoUrl);
    const pathParts = url.pathname.split('/');
    const blobName = pathParts.slice(2).join('/'); // Skip account and container
    
    // Get blob client
    const containerClient = blobServiceClient.getContainerClient(containerName);
    const blockBlobClient = containerClient.getBlockBlobClient(blobName);
    
    // Delete the blob
    await blockBlobClient.delete();
    
    res.json({
      success: true,
      message: 'Photo deleted successfully'
    });
    
  } catch (error) {
    console.error('Error deleting photo from blob storage:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to delete photo'
    });
  }
});

/**
 * Serve image from blob storage (proxy endpoint)
 * GET /api/photoUpload/serve/:blobName
 */
router.get('/serve/*', async (req, res) => {
  try {
    const blobName = req.params[0]; // Get the full path after /serve/

    if (!blobServiceClient) {
      return res.status(500).json({ 
        success: false, 
        error: 'Azure Storage not configured' 
      });
    }

    if (!blobName) {
      return res.status(400).json({ 
        success: false, 
        error: 'Missing blob name' 
      });
    }

    // Get blob client
    const containerClient = blobServiceClient.getContainerClient(containerName);
    const blockBlobClient = containerClient.getBlockBlobClient(blobName);
    
    // Check if blob exists
    const exists = await blockBlobClient.exists();
    if (!exists) {
      return res.status(404).json({
        success: false,
        error: 'Image not found'
      });
    }

    // Get blob properties
    const properties = await blockBlobClient.getProperties();
    
    // Set appropriate headers
    res.setHeader('Content-Type', properties.contentType || 'image/jpeg');
    res.setHeader('Content-Length', properties.contentLength);
    res.setHeader('Cache-Control', 'public, max-age=31536000'); // Cache for 1 year
    
    // Stream the blob to response
    const downloadResponse = await blockBlobClient.download();
    downloadResponse.readableStreamBody.pipe(res);
    
  } catch (error) {
    console.error('Error serving image from blob storage:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to serve image'
    });
  }
});

module.exports = router; 