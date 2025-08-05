export interface PhotoUploadResult {
  success: boolean;
  url?: string;
  error?: string;
}

export class PhotoUploadService {
  private static instance: PhotoUploadService;
  private apiBaseUrl: string;

  private constructor() {
    this.apiBaseUrl = import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001';
  }

  public static getInstance(): PhotoUploadService {
    if (!PhotoUploadService.instance) {
      PhotoUploadService.instance = new PhotoUploadService();
    }
    return PhotoUploadService.instance;
  }

  /**
   * Upload a photo to Azure Blob Storage via backend API
   * @param base64Data - Base64 encoded image data
   * @param assetId - ID of the asset
   * @param photoType - Type of photo (e.g., 'photo', 'before', 'after')
   * @returns Promise<PhotoUploadResult>
   */
  public async uploadPhoto(
    base64Data: string, 
    assetId: string, 
    photoType: string = 'photo'
  ): Promise<PhotoUploadResult> {
    try {
      console.log(`[PhotoUploadService] Uploading photo:`, { assetId, photoType, base64DataLength: base64Data.length });
      
      const response = await fetch(`${this.apiBaseUrl}/api/photoUpload/base64`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          base64Data,
          assetId,
          photoType
        })
      });

      console.log(`[PhotoUploadService] Response status:`, response.status);
      
      const result = await response.json();
      console.log(`[PhotoUploadService] Response result:`, result);
      
      if (response.ok && result.success) {
        // Convert blob URL to proxy URL
        const proxyUrl = this.convertBlobUrlToProxyUrl(result.url);
        console.log(`[PhotoUploadService] Upload successful, proxy URL:`, proxyUrl);
        return {
          success: true,
          url: proxyUrl
        };
      } else {
        console.error(`[PhotoUploadService] Upload failed:`, result.error);
        return {
          success: false,
          error: result.error || 'Upload failed'
        };
      }
      
    } catch (error) {
      console.error('[PhotoUploadService] Error uploading photo:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred'
      };
    }
  }

  /**
   * Upload a file to Azure Blob Storage via backend API
   * @param file - File object from input
   * @param assetId - ID of the asset
   * @param photoType - Type of photo (e.g., 'photo', 'before', 'after')
   * @returns Promise<PhotoUploadResult>
   */
  public async uploadFile(
    file: File, 
    assetId: string, 
    photoType: string = 'photo'
  ): Promise<PhotoUploadResult> {
    try {
      const formData = new FormData();
      formData.append('photo', file);
      formData.append('assetId', assetId);
      formData.append('photoType', photoType);

      const response = await fetch(`${this.apiBaseUrl}/api/photoUpload/file`, {
        method: 'POST',
        body: formData
      });

      const result = await response.json();
      
      if (response.ok && result.success) {
        // Convert blob URL to proxy URL
        const proxyUrl = this.convertBlobUrlToProxyUrl(result.url);
        return {
          success: true,
          url: proxyUrl
        };
      } else {
        return {
          success: false,
          error: result.error || 'Upload failed'
        };
      }
      
    } catch (error) {
      console.error('Error uploading file:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred'
      };
    }
  }

  /**
   * Delete a photo from Azure Blob Storage via backend API
   * @param photoUrl - URL of the photo to delete
   * @returns Promise<boolean>
   */
  public async deletePhoto(photoUrl: string): Promise<boolean> {
    try {
      const response = await fetch(`${this.apiBaseUrl}/api/photoUpload/delete`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ photoUrl })
      });

      const result = await response.json();
      
      return response.ok && result.success;
    } catch (error) {
      console.error('Error deleting photo:', error);
      return false;
    }
  }

  /**
   * Convert blob URL to proxy URL for serving images
   * @param blobUrl - Original blob storage URL
   * @returns Proxy URL that goes through our backend
   */
  private convertBlobUrlToProxyUrl(blobUrl: string): string {
    try {
      const url = new URL(blobUrl);
      const pathParts = url.pathname.split('/');
      const blobName = pathParts.slice(2).join('/'); // Skip account and container
      return `${this.apiBaseUrl}/api/photoUpload/serve/${blobName}`;
    } catch (error) {
      console.error('Error converting blob URL to proxy URL:', error);
      return blobUrl; // Fallback to original URL
    }
  }

  /**
   * Convert any photo URL to use proxy if it's a blob URL
   * @param photoUrl - Photo URL (could be blob URL or already proxy URL)
   * @returns Proxy URL for blob URLs, original URL for others
   */
  public convertToProxyUrl(photoUrl: string): string {
    if (!photoUrl) return photoUrl;
    
    // If it's already a proxy URL, return as is
    if (photoUrl.includes('/api/photoUpload/serve/')) {
      return photoUrl;
    }
    
    // If it's a blob URL, convert to proxy
    if (photoUrl.includes('.blob.core.windows.net/')) {
      return this.convertBlobUrlToProxyUrl(photoUrl);
    }
    
    // Otherwise return as is
    return photoUrl;
  }
}

// Export singleton instance
export const photoUploadService = PhotoUploadService.getInstance(); 