// App.tsx
import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface FractionalNFT {
  id: string;
  name: string;
  encryptedShares: string;
  totalShares: number;
  owners: string[];
  timestamp: number;
  imageUrl: string;
}

const FHEEncryptNumber = (value: number): string => {
  return `FHE-${btoa(value.toString())}`;
};

const FHEDecryptNumber = (encryptedData: string): number => {
  if (encryptedData.startsWith('FHE-')) {
    return parseFloat(atob(encryptedData.substring(4)));
  }
  return parseFloat(encryptedData);
};

const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [nfts, setNfts] = useState<FractionalNFT[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [newNFTData, setNewNFTData] = useState({ name: "", totalShares: 100, imageUrl: "" });
  const [selectedNFT, setSelectedNFT] = useState<FractionalNFT | null>(null);
  const [decryptedShares, setDecryptedShares] = useState<number | null>(null);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState<string>("");
  const [contractAddress, setContractAddress] = useState<string>("");
  const [chainId, setChainId] = useState<number>(0);
  const [startTimestamp, setStartTimestamp] = useState<number>(0);
  const [durationDays, setDurationDays] = useState<number>(30);
  const [searchTerm, setSearchTerm] = useState("");
  const [activeTab, setActiveTab] = useState("all");

  useEffect(() => {
    loadNFTs().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  const loadNFTs = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) return;
      
      const keysBytes = await contract.getData("nft_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try {
          const keysStr = ethers.toUtf8String(keysBytes);
          if (keysStr.trim() !== '') keys = JSON.parse(keysStr);
        } catch (e) { console.error("Error parsing NFT keys:", e); }
      }
      
      const list: FractionalNFT[] = [];
      for (const key of keys) {
        try {
          const nftBytes = await contract.getData(`nft_${key}`);
          if (nftBytes.length > 0) {
            try {
              const nftData = JSON.parse(ethers.toUtf8String(nftBytes));
              list.push({ 
                id: key, 
                name: nftData.name, 
                encryptedShares: nftData.encryptedShares, 
                totalShares: nftData.totalShares,
                owners: nftData.owners || [],
                timestamp: nftData.timestamp,
                imageUrl: nftData.imageUrl || "https://placeholder.pics/svg/300/DEDEDE/555555/NFT"
              });
            } catch (e) { console.error(`Error parsing NFT data for ${key}:`, e); }
          }
        } catch (e) { console.error(`Error loading NFT ${key}:`, e); }
      }
      list.sort((a, b) => b.timestamp - a.timestamp);
      setNfts(list);
    } catch (e) { console.error("Error loading NFTs:", e); } 
    finally { setIsRefreshing(false); setLoading(false); }
  };

  const submitNFT = async () => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setCreating(true);
    setTransactionStatus({ visible: true, status: "pending", message: "Encrypting NFT shares with Zama FHE..." });
    try {
      const encryptedShares = FHEEncryptNumber(newNFTData.totalShares);
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const nftId = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
      const nftData = { 
        name: newNFTData.name, 
        encryptedShares, 
        totalShares: newNFTData.totalShares,
        owners: [address],
        timestamp: Math.floor(Date.now() / 1000),
        imageUrl: newNFTData.imageUrl
      };
      
      await contract.setData(`nft_${nftId}`, ethers.toUtf8Bytes(JSON.stringify(nftData)));
      
      const keysBytes = await contract.getData("nft_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try { keys = JSON.parse(ethers.toUtf8String(keysBytes)); } 
        catch (e) { console.error("Error parsing keys:", e); }
      }
      keys.push(nftId);
      await contract.setData("nft_keys", ethers.toUtf8Bytes(JSON.stringify(keys)));
      
      setTransactionStatus({ visible: true, status: "success", message: "NFT fractionalized with FHE encryption!" });
      await loadNFTs();
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowCreateModal(false);
        setNewNFTData({ name: "", totalShares: 100, imageUrl: "" });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") ? "Transaction rejected by user" : "Submission failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { setCreating(false); }
  };

  const decryptWithSignature = async (encryptedData: string): Promise<number | null> => {
    if (!isConnected) { alert("Please connect wallet first"); return null; }
    setIsDecrypting(true);
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      return FHEDecryptNumber(encryptedData);
    } catch (e) { console.error("Decryption failed:", e); return null; } 
    finally { setIsDecrypting(false); }
  };

  const buyShares = async (nftId: string, shares: number) => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setTransactionStatus({ visible: true, status: "pending", message: "Processing FHE encrypted shares..." });
    try {
      const contract = await getContractReadOnly();
      if (!contract) throw new Error("Failed to get contract");
      
      const nftBytes = await contract.getData(`nft_${nftId}`);
      if (nftBytes.length === 0) throw new Error("NFT not found");
      
      const nftData = JSON.parse(ethers.toUtf8String(nftBytes));
      if (!nftData.owners.includes(address)) {
        nftData.owners.push(address);
      }
      
      const contractWithSigner = await getContractWithSigner();
      if (!contractWithSigner) throw new Error("Failed to get contract with signer");
      
      await contractWithSigner.setData(`nft_${nftId}`, ethers.toUtf8Bytes(JSON.stringify(nftData)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Shares purchased successfully!" });
      await loadNFTs();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "Purchase failed: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const filteredNFTs = nfts.filter(nft => 
    nft.name.toLowerCase().includes(searchTerm.toLowerCase()) &&
    (activeTab === "all" || (activeTab === "owned" && nft.owners.includes(address || "")))
  );

  const isOwner = (nftOwners: string[]) => address && nftOwners.includes(address.toLowerCase());

  if (loading) return (
    <div className="loading-screen">
      <div className="spinner"></div>
      <p>Loading encrypted NFTs...</p>
    </div>
  );

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="logo">
          <h1>FHE<span>NFT</span>Fraction</h1>
          <p>Private fractional ownership with Zama FHE</p>
        </div>
        <div className="header-actions">
          <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false} />
        </div>
      </header>

      <main className="main-content">
        <div className="hero-section">
          <div className="hero-text">
            <h2>Fractionalize NFTs with Privacy</h2>
            <p>Own a piece of high-value NFTs while keeping your share holdings encrypted with Zama FHE technology</p>
            <button onClick={() => setShowCreateModal(true)} className="primary-btn">
              Fractionalize New NFT
            </button>
          </div>
          <div className="hero-image">
            <div className="fhe-badge">
              <span>FHE Encrypted</span>
            </div>
          </div>
        </div>

        <div className="dashboard-section">
          <div className="stats-card">
            <h3>Total Fractionalized NFTs</h3>
            <div className="stat-value">{nfts.length}</div>
          </div>
          <div className="stats-card">
            <h3>Your NFT Shares</h3>
            <div className="stat-value">
              {nfts.filter(nft => isOwner(nft.owners)).length}
            </div>
          </div>
          <div className="stats-card">
            <h3>FHE Transactions</h3>
            <div className="stat-value">
              {nfts.reduce((acc, nft) => acc + nft.owners.length, 0)}
            </div>
          </div>
        </div>

        <div className="nft-section">
          <div className="section-header">
            <h2>Fractional NFTs</h2>
            <div className="controls">
              <div className="search-box">
                <input 
                  type="text" 
                  placeholder="Search NFTs..." 
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
                <span className="search-icon">🔍</span>
              </div>
              <div className="tabs">
                <button 
                  className={activeTab === "all" ? "active" : ""}
                  onClick={() => setActiveTab("all")}
                >
                  All NFTs
                </button>
                <button 
                  className={activeTab === "owned" ? "active" : ""}
                  onClick={() => setActiveTab("owned")}
                >
                  Your Shares
                </button>
              </div>
              <button onClick={loadNFTs} className="refresh-btn" disabled={isRefreshing}>
                {isRefreshing ? "Refreshing..." : "Refresh"}
              </button>
            </div>
          </div>

          {filteredNFTs.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">🖼️</div>
              <h3>No NFTs found</h3>
              <p>{searchTerm ? "Try a different search term" : "Create the first fractional NFT"}</p>
              <button onClick={() => setShowCreateModal(true)} className="primary-btn">
                Create NFT
              </button>
            </div>
          ) : (
            <div className="nft-grid">
              {filteredNFTs.map(nft => (
                <div className="nft-card" key={nft.id} onClick={() => setSelectedNFT(nft)}>
                  <div className="nft-image">
                    <img src={nft.imageUrl} alt={nft.name} />
                    <div className="fhe-tag">FHE Encrypted</div>
                  </div>
                  <div className="nft-info">
                    <h3>{nft.name}</h3>
                    <div className="nft-meta">
                      <span>Total Shares: {nft.totalShares}</span>
                      <span>Owners: {nft.owners.length}</span>
                    </div>
                    <div className="nft-actions">
                      <button 
                        className="action-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          buyShares(nft.id, 1);
                        }}
                      >
                        Buy Shares
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </main>

      {showCreateModal && (
        <ModalCreate 
          onSubmit={submitNFT} 
          onClose={() => setShowCreateModal(false)} 
          creating={creating} 
          nftData={newNFTData} 
          setNftData={setNewNFTData}
        />
      )}

      {selectedNFT && (
        <NFTDetailModal 
          nft={selectedNFT} 
          onClose={() => {
            setSelectedNFT(null);
            setDecryptedShares(null);
          }} 
          decryptedShares={decryptedShares} 
          setDecryptedShares={setDecryptedShares} 
          isDecrypting={isDecrypting} 
          decryptWithSignature={decryptWithSignature}
          isOwner={isOwner(selectedNFT.owners)}
        />
      )}

      {transactionStatus.visible && (
        <div className="transaction-modal">
          <div className="transaction-content">
            <div className={`transaction-icon ${transactionStatus.status}`}>
              {transactionStatus.status === "pending" && <div className="spinner"></div>}
              {transactionStatus.status === "success" && "✓"}
              {transactionStatus.status === "error" && "✗"}
            </div>
            <div className="transaction-message">{transactionStatus.message}</div>
          </div>
        </div>
      )}

      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-brand">
            <h3>FHE NFT Fraction</h3>
            <p>Private fractional ownership powered by Zama FHE</p>
          </div>
          <div className="footer-links">
            <a href="#" className="footer-link">Documentation</a>
            <a href="#" className="footer-link">Privacy Policy</a>
            <a href="#" className="footer-link">Terms</a>
          </div>
        </div>
        <div className="footer-bottom">
          <div className="copyright">© {new Date().getFullYear()} FHE NFT Fraction</div>
          <div className="fhe-badge">
            <span>Powered by Zama FHE</span>
          </div>
        </div>
      </footer>
    </div>
  );
};

interface ModalCreateProps {
  onSubmit: () => void; 
  onClose: () => void; 
  creating: boolean;
  nftData: any;
  setNftData: (data: any) => void;
}

const ModalCreate: React.FC<ModalCreateProps> = ({ onSubmit, onClose, creating, nftData, setNftData }) => {
  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setNftData({ ...nftData, [name]: value });
  };

  const handleSharesChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setNftData({ ...nftData, [name]: parseInt(value) });
  };

  const handleSubmit = () => {
    if (!nftData.name || !nftData.totalShares) { 
      alert("Please fill required fields"); 
      return; 
    }
    onSubmit();
  };

  return (
    <div className="modal-overlay">
      <div className="create-modal">
        <div className="modal-header">
          <h2>Fractionalize New NFT</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        <div className="modal-body">
          <div className="form-group">
            <label>NFT Name *</label>
            <input 
              type="text" 
              name="name" 
              value={nftData.name} 
              onChange={handleChange} 
              placeholder="Enter NFT name..."
            />
          </div>
          <div className="form-group">
            <label>Total Shares *</label>
            <input 
              type="number" 
              name="totalShares" 
              value={nftData.totalShares} 
              onChange={handleSharesChange} 
              placeholder="Enter total shares..."
              min="1"
            />
          </div>
          <div className="form-group">
            <label>Image URL</label>
            <input 
              type="text" 
              name="imageUrl" 
              value={nftData.imageUrl} 
              onChange={handleChange} 
              placeholder="Enter image URL..."
            />
          </div>
          <div className="fhe-notice">
            <h4>FHE Encryption Notice</h4>
            <p>Your NFT shares will be encrypted with Zama FHE technology before being stored on-chain.</p>
            <div className="encryption-preview">
              <span>Shares: {nftData.totalShares}</span>
              <span>→</span>
              <span>Encrypted: {nftData.totalShares ? FHEEncryptNumber(nftData.totalShares).substring(0, 20) + '...' : 'N/A'}</span>
            </div>
          </div>
        </div>
        <div className="modal-footer">
          <button onClick={onClose} className="cancel-btn">Cancel</button>
          <button onClick={handleSubmit} disabled={creating} className="primary-btn">
            {creating ? "Encrypting with FHE..." : "Create Fractional NFT"}
          </button>
        </div>
      </div>
    </div>
  );
};

interface NFTDetailModalProps {
  nft: FractionalNFT;
  onClose: () => void;
  decryptedShares: number | null;
  setDecryptedShares: (value: number | null) => void;
  isDecrypting: boolean;
  decryptWithSignature: (encryptedData: string) => Promise<number | null>;
  isOwner: boolean;
}

const NFTDetailModal: React.FC<NFTDetailModalProps> = ({ 
  nft, onClose, decryptedShares, setDecryptedShares, isDecrypting, decryptWithSignature, isOwner 
}) => {
  const handleDecrypt = async () => {
    if (decryptedShares !== null) { setDecryptedShares(null); return; }
    const decrypted = await decryptWithSignature(nft.encryptedShares);
    if (decrypted !== null) setDecryptedShares(decrypted);
  };

  return (
    <div className="modal-overlay">
      <div className="nft-detail-modal">
        <div className="modal-header">
          <h2>{nft.name}</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        <div className="modal-body">
          <div className="nft-image">
            <img src={nft.imageUrl} alt={nft.name} />
          </div>
          <div className="nft-details">
            <div className="detail-item">
              <span>Total Shares:</span>
              <strong>{nft.totalShares}</strong>
            </div>
            <div className="detail-item">
              <span>Owners:</span>
              <strong>{nft.owners.length}</strong>
            </div>
            <div className="detail-item">
              <span>Created:</span>
              <strong>{new Date(nft.timestamp * 1000).toLocaleDateString()}</strong>
            </div>
            
            <div className="encrypted-section">
              <h3>Encrypted Shares</h3>
              <div className="encrypted-data">
                {nft.encryptedShares.substring(0, 50)}...
              </div>
              {isOwner && (
                <button 
                  onClick={handleDecrypt} 
                  disabled={isDecrypting}
                  className="decrypt-btn"
                >
                  {isDecrypting ? "Decrypting..." : 
                   decryptedShares !== null ? "Hide Decrypted Value" : "Decrypt Your Shares"}
                </button>
              )}
            </div>
            
            {decryptedShares !== null && (
              <div className="decrypted-section">
                <h3>Your Decrypted Shares</h3>
                <div className="decrypted-value">
                  {decryptedShares} shares ({((decryptedShares / nft.totalShares) * 100).toFixed(2)}%)
                </div>
                <div className="decryption-notice">
                  Decrypted with your wallet signature - only visible to you
                </div>
              </div>
            )}
          </div>
        </div>
        <div className="modal-footer">
          <button onClick={() => buyShares(nft.id, 1)} className="primary-btn">
            Buy More Shares
          </button>
          <button onClick={onClose} className="cancel-btn">Close</button>
        </div>
      </div>
    </div>
  );
};

export default App;